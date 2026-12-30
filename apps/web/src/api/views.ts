import apiClient from './client';
import type { Step } from '@/lib/analysis/steps';
import type { Setting } from '@/lib/analysis/types';
import type { Run } from '@/components/explore/runs';

/** The tools open under the graph, with their settings, what people said the parameters are, and their own formulas. */
export interface Analysis {
  open: boolean;
  /** Orion picks the tools that suit the data, until someone picks their own. */
  auto: boolean;
  tools: Array<{ id: string; params: Record<string, Setting> }>;
  /** `device:key` → kind. */
  kinds: Record<string, string>;
  formulas: Array<{ key: string; label: string; unit: string; expr: string }>;
  /** Work done on the signal, in order. */
  steps: Step[];
  /** The part of the graph the tools work on; without it they take everything on screen. */
  focus?: { from: number; to: number };
}
/** What Explore shows. It names devices and times only; the readings are always fetched for whoever opens it. */
export interface ExploreState {
  devices: string[]; fields: string[]; runs: Run[]; comparing: boolean;
  stacked: boolean; normalize: boolean; area: boolean;
  /** A fixed period, or the length of a view that always ends now. */
  from?: number; to?: number; span?: number;
  analysis?: Analysis;
}
export interface SavedView { id: string; name: string; shared: boolean; mine: boolean; owner: string; state: ExploreState; updatedAt: string }

export const viewsApi = {
  list: () => apiClient.get<{ data: SavedView[] }>('/views').then(r => r.data.data),
  create: (body: { name: string; shared: boolean; state: ExploreState }) => apiClient.post<SavedView>('/views', body).then(r => r.data),
  update: (id: string, body: Partial<{ name: string; shared: boolean; state: ExploreState }>) => apiClient.patch<SavedView>(`/views/${id}`, body).then(r => r.data),
  remove: (id: string) => apiClient.delete(`/views/${id}`),
};
