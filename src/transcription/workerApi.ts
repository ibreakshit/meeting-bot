import type { ManifestUpdate, TranscriptQueue } from './queue';
import type { ArtifactManifest, ClaimedTranscriptJob, TranscriptManifest } from './types';

export class WorkerApi {
  constructor(private readonly base: URL, private readonly key: string, private readonly signal: AbortSignal) {}

  private async post(path: string, body: object, signal = this.signal): Promise<Response> {
    const response = await fetch(new URL(path, this.base), {
      method: 'POST', headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
    if (!response.ok && response.status !== 409) {
      throw new Error(`Worker API ${response.status >= 500 ? 'service unavailable' : 'request rejected'} (${response.status})`);
    }
    return response;
  }

  async claim(): Promise<ClaimedTranscriptJob | null> {
    const response = await this.post('claim', {});
    return response.status === 204 ? null : await response.json() as ClaimedTranscriptJob;
  }

  async get(jobId: string, token: string): Promise<TranscriptManifest | null> {
    const response = await this.post(`${jobId}/read`, { token });
    return response.ok ? await response.json() as TranscriptManifest : null;
  }

  async renew(jobId: string, token: string): Promise<boolean> {
    return (await this.post(`${jobId}/renew`, { token })).ok;
  }

  async publish(jobId: string, token: string, update: ManifestUpdate): Promise<boolean> {
    return (await this.post(`${jobId}/progress`, { token, update })).ok;
  }

  async finish(jobId: string, token: string, update: ManifestUpdate = {}): Promise<boolean> {
    return (await this.post(`${jobId}/finish`, { token, update })).ok;
  }

  async fail(jobId: string, token: string, stage: Parameters<TranscriptQueue['fail']>[2], error: string): Promise<boolean> {
    return (await this.post(`${jobId}/fail`, { token, stage, error })).ok;
  }

  async readOriginal(claim: ClaimedTranscriptJob, revision: string, name: keyof ArtifactManifest['keys'], signal?: AbortSignal): Promise<Buffer> {
    const response = await this.post(`${claim.jobId}/artifact`, { token: claim.token, revision, name }, signal);
    if (!response.ok) throw new Error('Transcript ownership lost');
    return Buffer.from(await response.arrayBuffer());
  }
}
