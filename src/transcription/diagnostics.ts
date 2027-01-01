// Exception text from models, libraries and storage may contain meeting data or credentials.
const errorClasses = new Set([
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'TimeoutError', 'AbortError',
  'SourceConflictError', 'RuntimeError', 'ValueError', 'KeyError', 'OSError',
  'FileNotFoundError', 'PermissionError', 'MemoryError', 'CalledProcessError',
  'JSONDecodeError', 'FFmpegError', 'InvalidArgumentError',
  'HTTPError', 'InvalidDataError', 'NoSuchKey', 'AccessDenied', 'InternalError',
]);
const safeMessages = [
  'CrispASR Vulkan alignment returned no words',
  'Alignment segment is outside the audio',
  'NeMo returned invalid diarization JSON',
  'whisper.cpp returned an unsupported or missing language',
  'whisper.cpp returned invalid segment timestamps or text',
  'whisper.cpp response is missing timestamped segments',
  'Recording content changed',
  'Recording ETag unavailable',
  'Recording changed during download',
  'Recording bucket mismatch',
  'Invalid WhisperX completion metadata',
];
const safePrefixes = [
  'whisper.cpp transcription failed',
  'NeMo Vulkan diarization failed',
];
const safeCodes = new Set(['ENOENT', 'EACCES', 'ENOSPC', 'EMFILE', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND']);

export function safeDiagnostic(name: unknown, message: unknown, code?: unknown) {
  return {
    errorClass: typeof name === 'string' && errorClasses.has(name) ? name : 'UnknownError',
    message: safeMessages.find(allowed => allowed === message)
      ?? safePrefixes.find(prefix => typeof message === 'string' && message.startsWith(prefix + ':'))
      ?? (typeof code === 'string' && safeCodes.has(code) ? code : 'Error details withheld'),
  };
}
