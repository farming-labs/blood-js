#if !defined(_WIN64) || !defined(__x86_64__)
#error The Windows CRT adapter requires an x64 Windows target.
#endif

// Blood targets the MSVC ABI. MinGW's compiler-rt supplies the same x64 stack
// probe under its GNU name. The floating-point marker normally comes from MSVC.
#pragma comment(linker, "/alternatename:__chkstk=___chkstk_ms")
int _fltused = 0x9875;
