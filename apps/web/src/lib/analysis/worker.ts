import { runTool } from './tools';
import { TooLittle, type Job, type Result } from './types';

export type Reply = { id: number; result: Result } | { id: number; error: string; plain: boolean };
export function answer(id: number, job: Job): Reply {
  try { return { id, result: runTool(job) }; }
  catch (e) { return { id, error: e instanceof TooLittle ? e.message : 'This tool could not work with these readings. Try another period or other settings.', plain: e instanceof TooLittle }; }
}
if (typeof document === 'undefined' && typeof self !== 'undefined' && 'postMessage' in self) self.onmessage = (e: MessageEvent<{ id: number; job: Job }>) => (self as unknown as Worker).postMessage(answer(e.data.id, e.data.job));
