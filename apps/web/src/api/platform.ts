import apiClient from './client';

export interface PlatformOverview { [key: string]: any; growth: Array<{ date: string; users: number; devices: number }> }
export interface Page<T> { total: number; data: T[] }
export type ListParams = { search?: string; limit?: number; offset?: number; orgId?: string };

const list = <T>(path: string) => (params: ListParams) => apiClient.get<Page<T>>(`/platform/${path}`, { params }).then(r => r.data);

/** Overseer endpoints: every organisation on the server. The API answers 404 to everyone else. */
export const platformApi = {
  overview: () => apiClient.get<PlatformOverview>('/platform/overview').then(r => r.data),
  orgs: list<any>('orgs'),
  users: list<any>('users'),
  devices: list<any>('devices'),
  audit: list<any>('audit'),
  suspendOrg: (id: string, suspended: boolean) => apiClient.patch(`/platform/orgs/${id}`, { suspended }),
  setUserActive: (id: string, isActive: boolean) => apiClient.patch(`/platform/users/${id}`, { isActive }),
  signOutUser: (id: string) => apiClient.post(`/platform/users/${id}/sign-out`),
};
