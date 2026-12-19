import { spawn } from 'node:child_process';
import { access, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { loadTranscriptionConfig } from './config';
import type { TranscriptionConfig } from './config';

export interface RawTranscriptArtifacts {
  json: string; display: string; txt: string; srt: string; vtt: string; diarization: string;
  runtime?: string; meetingContext?: string; language: string; warnings: string[];
}
interface RunnerInput { audioPath: string; outputDirectory: string; signal: AbortSignal; meetingContextPath?: string }
async function runnerEnvironment(config: TranscriptionConfig): Promise<NodeJS.ProcessEnv> {
  const venv = dirname(dirname(config.python));
  const libraries = [join(venv, 'lib/ffmpeg')];
  for (const name of await readdir(join(venv, 'lib')).catch(() => [])) {
    if (/^python\d/.test(name)) libraries.unshift(join(venv, 'lib', name, 'site-packages/av.libs'));
  }
  return { ...process.env,
    PATH: [join(venv, 'bin'), process.env.NEMO_SPEECH_BIN_DIR || join(config.aiRoot, 'runtimes/nemo-speech-0.3.0-vulkan/bin'), process.env.PATH].filter(Boolean).join(':'),
    LD_LIBRARY_PATH: [...libraries, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
    PYTHONPATH: [config.whisperxRoot, process.env.PYTHONPATH].filter(Boolean).join(':'),
    NEMO_SPEECH_MODEL_DIR: process.env.NEMO_SPEECH_MODEL_DIR || join(config.aiRoot, 'models/gguf/nemotron-diarization'),
    CRISPASR_CACHE_DIR: process.env.CRISPASR_CACHE_DIR || join(config.aiRoot, 'models/gguf/forced-alignment'),
    WHISPER_CPP_URL: config.whisperUrl };
}
async function invoke(args: string[], signal: AbortSignal, config: TranscriptionConfig): Promise<void> {
  signal.throwIfAborted();
  const env = await runnerEnvironment(config);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(config.python, [config.runner, ...args], {
      env, shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    let diagnostics = '';
    let stopped: string | undefined;
    let escalation: NodeJS.Timeout | undefined;
    const append = (data: Buffer) => { diagnostics = (diagnostics + data.toString()).slice(-65536); };
    child.stdout.on('data', append); child.stderr.on('data', append);
    const kill = (signal: NodeJS.Signals) => {
      if (child.pid) { try { process.kill(-child.pid, signal); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; } }
    };
    const stop = (reason: string) => {
      if (stopped) return;
      stopped = reason; kill('SIGTERM');
      escalation = setTimeout(() => kill('SIGKILL'), 3000);
    };
    const cancel = () => stop('cancelled');
    const timeout = setTimeout(() => stop('timeout'), config.stageTimeoutMs);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    child.once('error', error => { stopped = `failed: ${error.message}`; });
    child.once('close', code => {
      clearTimeout(timeout); if (escalation) clearTimeout(escalation);
      if (stopped) kill('SIGKILL');
      signal.removeEventListener('abort', cancel);
      if (stopped || code !== 0) reject(new Error(`WhisperX ${stopped || 'failed'} (exit ${code}): ${diagnostics}`));
      else resolve();
    });
  });
}

async function artifactPaths(outputDirectory: string) {
  const paths = { json: join(outputDirectory, 'transcript.json'), display: join(outputDirectory, 'display.json'),
    txt: join(outputDirectory, 'transcript.txt'), srt: join(outputDirectory, 'transcript.srt'), vtt: join(outputDirectory, 'transcript.vtt'),
    diarization: join(outputDirectory, 'diarization.json') };
  await Promise.all(Object.values(paths).map(path => access(path)));
  return paths;
}

async function run(input: RunnerInput, args: string[], config: TranscriptionConfig): Promise<RawTranscriptArtifacts> {
  const contextArgs = input.meetingContextPath ? ['--meeting-context', input.meetingContextPath] : [];
  await invoke([...args, ...contextArgs, '--audio', input.audioPath, '--output-dir', input.outputDirectory], input.signal, config);
  const metadata = JSON.parse(await readFile(join(input.outputDirectory, 'result.json'), 'utf8')) as { language: string; warnings: string[] };
  if (typeof metadata.language !== 'string' || !Array.isArray(metadata.warnings) || metadata.warnings.some(item => typeof item !== 'string')) throw new Error('Invalid WhisperX completion metadata');
  const paths = await artifactPaths(input.outputDirectory);
  return { ...paths, runtime: join(input.outputDirectory, 'result.json'), language: metadata.language, warnings: metadata.warnings };
}
export function runWhisperX(input: RunnerInput, config = loadTranscriptionConfig()): Promise<RawTranscriptArtifacts> {
  return run(input, ['transcribe'], config).then(async artifacts => {
    if (!input.meetingContextPath) return artifacts;
    const meetingContext = join(input.outputDirectory, 'meeting-context.json');
    await access(meetingContext);
    return { ...artifacts, meetingContext };
  });
}
export function realignTranscript(input: RunnerInput & { correctedSegmentsPath: string; diarizationPath: string }, config = loadTranscriptionConfig()): Promise<RawTranscriptArtifacts> {
  return run(input, ['realign', '--segments', input.correctedSegmentsPath, '--diarization', input.diarizationPath], config);
}

interface RelabelMapping { before: Record<string, string>; after: Record<string, string> }
export type RelabelResult = RelabelMapping & ({ status: 'unchanged' | 'regression' } | { status: 'changed'; artifacts: RawTranscriptArtifacts });

export async function renderRelabel(inputPath: string, outputDirectory: string, signal: AbortSignal, config = loadTranscriptionConfig()): Promise<RelabelResult> {
  await invoke(['relabel', '--relabel-input', inputPath, '--output-dir', outputDirectory], signal, config);
  const { status, before, after, language } = JSON.parse(await readFile(join(outputDirectory, 'result.json'), 'utf8'));
  const validNames = (value: unknown): value is Record<string, string> => value !== null && typeof value === 'object'
    && !Array.isArray(value) && Object.values(value).every(name => typeof name === 'string' && name.length > 0);
  if (!validNames(before) || !validNames(after)) throw new Error('Invalid relabel mapping');
  if (status === 'unchanged' || status === 'regression') return { status, before, after };
  if (status !== 'changed' || typeof language !== 'string') throw new Error('Invalid relabel result');
  const meetingContext = join(outputDirectory, 'meeting-context.json');
  await access(meetingContext);
  return { status, before, after, artifacts: { ...await artifactPaths(outputDirectory), meetingContext, language, warnings: [] } };
}
