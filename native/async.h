#ifndef BLOOD_JS_ASYNC_H
#define BLOOD_JS_ASYNC_H

#include "runtime.h"
#include "dispatch.h"
#include <string.h>

// The task owns either a shared Blood vector or a private C copy until the worker takes it.
#define BJ_CAPTURE(tag, type, kind, description)                                             \
    static bool bj_capture_##tag(napi_env env, napi_value value, const char *name,             \
                                 bj_bytes *fallback, uint64_t *owner) {                       \
        bj_bytes view;                                                                       \
        if (!bj_borrow_array(env, value, name, &view, kind, sizeof(type), description))       \
            return false;                                                                    \
        if (!view.len) return true;                                                          \
        *owner = bj_snapshot_##tag(view.data, view.len);                                      \
        if (blood_last_trap_code() != 0) {                                                   \
            napi_throw_error(env, "ERR_BLOOD_TRAP", blood_last_trap_msg());                   \
            return false;                                                                    \
        }                                                                                    \
        return *owner || bj_copy_array(env, view, sizeof(type), fallback);                    \
    }

// Each generated call stores this as its first member, followed by owned arguments and output.
typedef struct {
    napi_deferred deferred;
    napi_async_work work;
    pthread_t thread;
    void (*run)(void *);
    napi_value (*value)(napi_env, void *);
    void (*release)(void *);
    char *trap;
    bool trapped;
    bj_values values;
    bj_cancel *cancel;
    bj_channel *channel;
} bj_task;

static void bj_reject(napi_env env, napi_deferred deferred) {
    napi_value error;
    if (bj_ok(env, napi_get_and_clear_last_exception(env, &error))) {
        bj_ok(env, napi_reject_deferred(env, deferred, error));
    }
}

static void bj_execute(napi_env env, void *data) {
    (void)env;
    bj_task *task = data;
    task->run(data);
    // The trap record belongs to this thread and the next Blood call overwrites it.
    task->trapped = blood_last_trap_code() != 0;
    if (task->trapped) {
        const char *msg = blood_last_trap_msg();
        if (msg) {
            size_t size = strlen(msg) + 1;
            task->trap = malloc(size);
            if (task->trap) memcpy(task->trap, msg, size);
        }
    }
}

static void bj_dispose(napi_env env, bj_task *task) {
    if (env && task->work) bj_ok(env, napi_delete_async_work(env, task->work));
    bj_close_channel(env, task->channel);
    bj_clear_values(env, &task->values);
    if (task->release) task->release(task);
    free(task->trap);
    free(task);
}

static void bj_complete(napi_env env, napi_status status, void *data) {
    bj_task *task = data;
    bool aborted = task->cancel && task->cancel->aborted;
    bool detached = bj_unwatch(env, task->cancel);
    if (env && !aborted) {
        napi_value result = NULL;
        if (!detached) {
            bj_reject(env, task->deferred);
            bj_dispose(env, task);
            return;
        } else if (status == napi_cancelled) {
            napi_throw_error(env, "ERR_BLOOD_CANCELLED", "Node cancelled the Blood call.");
        } else if (status != napi_ok) {
            bj_ok(env, status);
        } else if (task->channel && task->channel->exception) {
            bj_restore_exception(env, task->channel);
        } else if (task->trapped) {
            napi_throw_error(env, "ERR_BLOOD_TRAP", task->trap ? task->trap : "Blood trapped.");
        } else {
            result = task->value(env, data);
        }
        if (result) bj_ok(env, napi_resolve_deferred(env, task->deferred, result));
        else bj_reject(env, task->deferred);
    }
    bj_dispose(env, task);
}

// A JS Promise may depend on every available libuv worker. Keep the waiting
// native stack off that pool and join it before disposing any owned arguments.
static void *bj_run_awaited(void *data) {
    bj_task *task = data;
    bj_channel *channel = task->channel;
    bj_execute(NULL, task);
    pthread_mutex_lock(&channel->lock);
    if (!channel->closed && channel->function) {
        napi_status status = napi_call_threadsafe_function(channel->function, task, napi_tsfn_nonblocking);
        if (status == napi_closing) channel->function = NULL;
    }
    pthread_mutex_unlock(&channel->lock);
    return NULL;
}

static void bj_finish_thread(napi_env env, void *data) {
    bj_task *task = data;
    pthread_join(task->thread, NULL);
    task->channel->finish = NULL;
    bj_complete(env, napi_ok, task);
}

static bool bj_start(napi_env env, bj_task *task, napi_value label, napi_value promise) {
    if (task->channel) task->channel->cancel = task->cancel;
    if (task->channel && task->channel->awaited) {
        if (!bj_ok(env, napi_create_reference(env, promise, 1, &task->channel->promise))) return false;
        if (pthread_create(&task->thread, NULL, bj_run_awaited, task) != 0) {
            napi_throw_error(env, "ERR_BLOOD_THREAD", "Cannot start the Blood thread. Reduce concurrent calls and try again.");
            return false;
        }
        task->channel->task = task;
        task->channel->finish = bj_finish_thread;
        if (task->cancel) {
            task->cancel->interrupt = bj_interrupt;
            task->cancel->context = task->channel;
        }
        return true;
    }
    return bj_ok(env, napi_create_async_work(env, NULL, label, bj_execute, bj_complete, task, &task->work)) &&
           bj_ok(env, napi_queue_async_work(env, task->work));
}

static napi_value bj_schedule(napi_env env, napi_callback_info info, const char *name,
                              size_t size, bool (*read)(napi_env, napi_callback_info, void *),
                              void (*run)(void *), napi_value (*value)(napi_env, void *),
                              void (*release)(void *)) {
    napi_deferred deferred;
    napi_value promise, label;
    if (!bj_ok(env, napi_create_promise(env, &deferred, &promise))) return NULL;

    bj_task *task = calloc(1, size);
    if (!task) {
        napi_throw_error(env, "ERR_BLOOD_MEMORY", "Could not allocate the Blood call.");
        bj_reject(env, deferred);
        return promise;
    }
    task->deferred = deferred;
    task->run = run;
    task->value = value;
    task->release = release;
    if (!read(env, info, task) ||
        !bj_ok(env, napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &label)) ||
        !bj_check_abort(env, task->cancel) ||
        !bj_start(env, task, label, promise)) {
        bj_reject(env, deferred);
        bj_unwatch(env, task->cancel);
        bj_dispose(env, task);
    } else if (task->cancel) {
        task->cancel->deferred = deferred;
        task->cancel->work = task->work;
    }
    return promise;
}

#endif
