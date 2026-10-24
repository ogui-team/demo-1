import { Worker } from 'node:worker_threads';
import os from 'node:os';

const WORKER_CODE = `
const { parentPort } = require('worker_threads');
parentPort.on('message', (req) => {
  const count = (req && req.vertexCount) || 0;
  const buf = new ArrayBuffer(count * 3 * 4);
  const view = new Float32Array(buf);
  for (let i = 0; i < view.length; i += 1) view[i] = i * 0.001;
  parentPort.postMessage({ buffer: buf }, [buf]);
});
`;

export interface MeshBuildRequest {
  vertexCount: number;
}

export class MeshBuildWorkerPool {
  private workers: Worker[] = [];
  private cursor = 0;
  private size: number;

  constructor(size = Math.max(1, (os.cpus()?.length ?? 2) - 1)) {
    this.size = Math.max(1, size);
    for (let i = 0; i < this.size; i += 1) {
      this.workers.push(new Worker(WORKER_CODE, { eval: true }));
    }
  }

  build(req: MeshBuildRequest): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
      const worker = this.workers[this.cursor % this.workers.length];
      this.cursor += 1;
      const handler = (msg: { buffer: ArrayBuffer }) => {
        worker.off('message', handler);
        worker.off('error', errHandler);
        resolve(msg.buffer);
      };
      const errHandler = (err: Error) => {
        worker.off('message', handler);
        worker.off('error', errHandler);
        reject(err);
      };
      worker.on('message', handler);
      worker.on('error', errHandler);
      worker.postMessage(req);
    });
  }

  buildSync(req: MeshBuildRequest): ArrayBuffer {
    const buf = new ArrayBuffer(req.vertexCount * 3 * 4);
    const view = new Float32Array(buf);
    for (let i = 0; i < view.length; i += 1) view[i] = i * 0.001;
    return buf;
  }

  dispose(): void {
    for (const w of this.workers) w.terminate();
    this.workers.length = 0;
  }
}
