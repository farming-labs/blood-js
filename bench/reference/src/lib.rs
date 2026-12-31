#[cfg(feature = "inplace")]
use napi::bindgen_prelude::BufferSlice;
use napi::bindgen_prelude::{AsyncTask, BigInt};
use napi::{Env, Result, Task};
use napi_derive::napi;

#[napi]
pub fn add(a: i32, b: i32) -> i32 {
    a + b
}

#[napi]
pub fn scale(x: f64, factor: f64) -> f64 {
    x * factor
}

#[napi]
pub fn greet(name: String) -> String {
    format!("Hello, {name}!")
}

#[napi]
pub fn sum(bytes: &[u8]) -> BigInt {
    BigInt::from(bytes.iter().map(|&n| u64::from(n)).sum::<u64>())
}

#[cfg(feature = "copy")]
#[napi]
pub fn copy(bytes: &[u8]) -> napi::bindgen_prelude::Buffer {
    bytes.to_vec().into()
}

#[cfg(feature = "inplace")]
#[napi]
pub fn copy_into(source: BufferSlice<'_>, mut target: BufferSlice<'_>) -> Result<BigInt> {
    let input = source.as_ptr_range();
    let destination = target.as_ptr_range();
    if !source.is_empty() && input.start < destination.end && destination.start < input.end {
        return Err(napi::Error::from_reason("Pass disjoint buffers."));
    }
    let Some(output) = target.get_mut(..source.len()) else {
        return Err(napi::Error::from_reason("The target is too small."));
    };
    output.copy_from_slice(&source);
    Ok(BigInt::from(source.len() as u64))
}

#[cfg(feature = "inplace")]
#[napi]
pub fn fill(mut bytes: BufferSlice<'_>, value: u8) {
    bytes.fill(value);
}

#[cfg(feature = "sums")]
#[napi]
pub fn blocked(bytes: &[u8]) -> BigInt {
    let total = bytes
        .chunks(8 * 1024 * 1024)
        .map(|block| u64::from(block.iter().map(|&byte| u32::from(byte)).sum::<u32>()))
        .sum::<u64>();
    BigInt::from(total)
}

#[napi]
pub async fn async_add(a: i32, b: i32) -> i32 {
    a + b
}

pub struct Addition(i32, i32);

impl Task for Addition {
    type Output = i32;
    type JsValue = i32;

    fn compute(&mut self) -> Result<Self::Output> {
        Ok(self.0 + self.1)
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
pub fn pool_add(a: i32, b: i32) -> AsyncTask<Addition> {
    AsyncTask::new(Addition(a, b))
}
