import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { telemetryApi } from '@/api/telemetry';
import { Sparkline } from '@/components/charts/Charts';

const DAY = 86_400_000;

/** The last 24 hours of one reading. Fetched only once the row is on screen, so long lists stay quick. */
export function DeviceTrend({ deviceId, field, label, color }: { deviceId: string; field?: string; label?: string; color: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!ref.current || seen) return;
    const watcher = new IntersectionObserver(([e]) => e.isIntersecting && setSeen(true), { rootMargin: '200px' });
    watcher.observe(ref.current);
    return () => watcher.disconnect();
  }, [seen]);

  const { data } = useQuery({
    queryKey: ['trend', deviceId, field],
    queryFn: () => telemetryApi.recent(deviceId, field!, DAY, 48),
    enabled: seen && !!field,
    staleTime: 5 * 60_000,
  });
  const points = data?.data.map(p => p.value) ?? [];
  return (
    <div ref={ref} style={{ minHeight: 32 }} title={label}>
      {points.length > 1 ? <Sparkline data={points} color={color} height={32} />
        : (data || !field) && <span className="faint" style={{ fontSize: 12, lineHeight: '32px' }}>{points.length ? 'One reading so far' : 'No readings'}</span>}
    </div>
  );
}
