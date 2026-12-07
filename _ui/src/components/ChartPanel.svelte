<script lang="ts">
  // A chart (charts.ts) as SVG in the viewport, with a cursor at the driven
  // parameter's value that follows Play. Same layout and scales as the
  // canvas drawing in renders (chart-draw.ts).
  import { seriesScales } from '../engine/chart-draw'
  import { chartValueAt, type ChartData } from '../engine/charts'

  let { data, cursor }: { data: ChartData; cursor?: number } = $props()

  const W = 300
  const L = 40
  const R = 8
  const B = 18
  const PH = 72
  const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2))

  const T = $derived(20 + data.series.length * 12)
  const H = $derived(T + PH + B)
  const pw = W - L - R
  const x0 = $derived(data.x[0])
  const x1 = $derived(data.x[data.x.length - 1])
  const X = (v: number) => L + ((v - x0) / (x1 - x0 || 1)) * pw
  const Y = $derived(seriesScales(data, T, PH))
  /** Series on a scale of their own show their range in the legend. */
  const own = $derived(data.series.length > 1 && data.series.some((_, i) => i > 0 && Y(i) !== Y(0)))
  const paths = $derived(data.series.map((s, si) => s.y.map((v, i) => `${i ? 'L' : 'M'}${X(data.x[i]).toFixed(1)},${Y(si)(v).toFixed(1)}`).join('')))
  const on = $derived(cursor !== undefined && cursor >= x0 && cursor <= x1)
</script>

<svg viewBox="0 0 {W} {H}" width={W} height={H} class="block" role="img" aria-label={data.title}>
  <text x="6" y="14" class="fill-ink text-[11px] font-semibold">{data.title}</text>
  {#each data.series as s, i (i)}
    <text x="6" y={27 + i * 12} fill={s.color} class="font-mono text-[9.5px]">■ {s.label}  {on ? fmt(chartValueAt(data, i, cursor!)) : `Δ${fmt(s.span)}`}{s.unit}{own ? `  [${fmt(s.min)}…${fmt(s.max)}]` : ''}</text>
  {/each}
  <rect x={L} y={T} width={pw} height={PH} fill="none" stroke="var(--line)" />
  {#if data.series[0]}
    {@const s = data.series[0]}
    <text x={L - 3} y={Y(0)(s.max) + 3} text-anchor="end" class="fill-ink-3 font-mono text-[9px]">{fmt(s.max)}</text>
    <text x={L - 3} y={Y(0)(s.min) + 3} text-anchor="end" class="fill-ink-3 font-mono text-[9px]">{fmt(s.min)}</text>
  {/if}
  <text x={L} y={H - 5} class="fill-ink-3 font-mono text-[9px]">{fmt(x0)}</text>
  <text x={W - R} y={H - 5} text-anchor="end" class="fill-ink-3 font-mono text-[9px]">{fmt(x1)} {data.param}</text>
  {#each data.series as s, i (i)}
    <path d={paths[i]} fill="none" stroke={s.color} stroke-width="1.6" />
  {/each}
  {#if on}
    <line x1={X(cursor!)} x2={X(cursor!)} y1={T} y2={T + PH} stroke="var(--text)" stroke-opacity="0.5" stroke-dasharray="3 3" />
    {#each data.series as s, i (i)}
      <circle cx={X(cursor!)} cy={Y(i)(chartValueAt(data, i, cursor!))} r="2.8" fill={s.color} />
    {/each}
  {/if}
</svg>
