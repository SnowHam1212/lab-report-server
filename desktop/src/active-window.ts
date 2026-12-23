import koffi from 'koffi';
import type { ActiveWindow } from './recorder.ts';

/** いちばん手前のウィンドウのアプリ名と題名を返す関数を作る（Windows専用） */
export function createActiveWindow(): () => (ActiveWindow & { pid: number }) | null {
  if (process.platform !== 'win32') throw new Error('いまはWindowsだけに対応しています');
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const GetForegroundWindow = user32.func('void* __stdcall GetForegroundWindow()');
  const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(void* hWnd, _Out_ uint16_t* text, int max)');
  const GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(void* hWnd, _Out_ uint32_t* pid)');
  const OpenProcess = kernel32.func('void* __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)');
  const QueryFullProcessImageNameW = kernel32.func('bool __stdcall QueryFullProcessImageNameW(void* process, uint32_t flags, _Out_ uint16_t* path, _Inout_ uint32_t* size)');
  const CloseHandle = kernel32.func('bool __stdcall CloseHandle(void* handle)');
  const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
  const text = (buf: Uint16Array, length: number) => Buffer.from(buf.buffer, 0, length * 2).toString('utf16le');

  return () => {
    const hwnd = GetForegroundWindow();
    if (!hwnd) return null;
    const title = new Uint16Array(1024);
    const length = GetWindowTextW(hwnd, title, title.length);
    const pid = [0];
    GetWindowThreadProcessId(hwnd, pid);
    const process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid[0]);
    if (!process) return null;
    try {
      const path = new Uint16Array(1024), size = [path.length];
      if (!QueryFullProcessImageNameW(process, 0, path, size)) return null;
      return { app: text(path, size[0]!).split('\\').pop()!, title: text(title, length), pid: pid[0]! };
    } finally { CloseHandle(process); }
  };
}
