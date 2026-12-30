import {
  LayoutDashboard, Activity, Bell, Map, Cpu, Sliders, Download, Zap, BarChart3, Users, Settings, Layout, Telescope, FlaskConical,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem { href: string; label: string; icon: LucideIcon; group?: string; hint: string; overseer?: boolean; admin?: boolean }

/** One list for the sidebar, the header title and the command palette. */
export const NAV: NavItem[] = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, hint: 'The whole fleet at a glance' },
  { href: '/explore', label: 'Explore', icon: Activity, group: 'Monitor', hint: 'Every reading, back through time' },
  { href: '/analytics', label: 'Analytics', icon: FlaskConical, hint: 'Trends, spectra, energy and other tools that suit your data' },
  { href: '/alerts', label: 'Alerts', icon: Bell, hint: 'What needs attention' },
  { href: '/map', label: 'Map', icon: Map, hint: 'Live positions, zones and routes' },
  { href: '/devices', label: 'Devices', icon: Cpu, group: 'Devices', hint: 'Register and manage hardware' },
  { href: '/control', label: 'Control', icon: Sliders, hint: 'Send commands' },
  { href: '/ota', label: 'Firmware', icon: Download, hint: 'Update devices over the air' },
  { href: '/rules', label: 'Rules', icon: Zap, group: 'Intelligence', hint: 'Automate what happens next' },
  { href: '/reports', label: 'Reports', icon: BarChart3, hint: 'Reports, Excel, PDF and data exports' },
  { href: '/pages', label: 'Pages', icon: Layout, group: 'Publish', hint: 'Build dashboards to share' },
  { href: '/users', label: 'Users', icon: Users, group: 'Admin', hint: 'People in this workspace', admin: true },
  { href: '/settings', label: 'Settings', icon: Settings, hint: 'Theme, security and data' },
  { href: '/overseer', label: 'Overseer', icon: Telescope, group: 'Platform', hint: 'Every account and device on this server', overseer: true },
];

/** Pages the server would refuse are not offered. */
export const navFor = (user: { role?: string; isPlatformAdmin?: boolean } | null) => NAV.filter(n =>
  (!n.overseer || user?.isPlatformAdmin) && (!n.admin || user?.role === 'admin' || user?.role === 'super_admin'));

export const isActive = (path: string, href: string) => path === href || path.startsWith(`${href}/`);
