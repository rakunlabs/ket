<script lang="ts">
  // The control panel of a design (set_controls) while Try it runs: its
  // controls, live readings, motors, screws and the emergency stop.
  import { OctagonX } from '@lucide/svelte'

  import type { Control } from '../engine/doc'
  import { controlDefault, controlRange } from '../engine/rig-run'
  import type { Trial } from '../lib/try.svelte'

  let { trial }: { trial: Trial } = $props()

  const rig = $derived(trial.rig)
  const shown = $derived(rig?.sensors.filter((s) => !s.hidden) ?? [])
  const fmt = (v: number | undefined) => {
    const x = v ?? 0
    const s = Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 1 ? x.toFixed(1) : x.toFixed(2)
    return s.replace(/^-(0\.?0*)$/, '$1')
  }
  const letGo = (c: Control) => {
    if (c.spring || c.kind === 'joystick') trial.set(c.name, controlDefault(c))
  }
</script>

{#if rig}
  <section class="pop corners absolute top-12 left-2 max-h-[calc(100%-7rem)] w-60 overflow-y-auto p-2.5 text-xs" aria-label="Control panel" data-control-panel>
    <div class="mb-2 truncate font-semibold">{rig.title ?? 'Control panel'}</div>
    <div class="flex flex-col gap-2">
      {#each rig.controls as c (c.name)}
        {@const label = c.label ?? c.name}
        {@const value = trial.controls[c.name]}
        {#if c.kind === 'switch'}
          <div class="flex items-center justify-between gap-2">
            <span class="truncate">{label}</span>
            <button role="switch" aria-checked={!!value} aria-label={label} class={['btn w-12 justify-center px-2 py-0.5', value && 'on']} onclick={() => trial.set(c.name, value ? 0 : 1)}>{value ? 'on' : 'off'}</button>
          </div>
        {:else if c.kind === 'button'}
          <button
            class={['btn w-full justify-center px-2 py-1', value && 'on']}
            onpointerdown={() => trial.set(c.name, 1)}
            onpointerup={() => trial.set(c.name, 0)}
            onpointerleave={() => trial.set(c.name, 0)}
            onpointercancel={() => trial.set(c.name, 0)}
            onkeydown={(e) => (e.key === 'Enter' || e.key === ' ') && trial.set(c.name, 1)}
            onkeyup={(e) => (e.key === 'Enter' || e.key === ' ') && trial.set(c.name, 0)}
            onblur={() => trial.set(c.name, 0)}>{label}</button
          >
        {:else if c.kind === 'choice'}
          <div>
            <div class="mb-0.5 truncate">{label}</div>
            <div class="flex border border-line-strong" role="radiogroup" aria-label={label}>
              {#each c.options ?? [] as o (o.value)}
                <button role="radio" aria-checked={value === o.value} class={['flex-1 px-1.5 py-0.5', value === o.value ? 'bg-sel text-sel-ink' : 'text-ink-2 hover:bg-hover']} onclick={() => trial.set(c.name, o.value)}>{o.label}</button>
              {/each}
            </div>
          </div>
        {:else}
          {@const [min, max] = controlRange(c)}
          <label class="block">
            <span class="flex justify-between gap-2"><span class="truncate">{label}</span><span class="num font-mono text-[11px] text-ink-2">{fmt(value)} {c.unit ?? ''}</span></span>
            <input
              type="range"
              class="h-1 w-full accent-[var(--text)]"
              {min}
              {max}
              step={c.step ?? (max - min) / 200}
              {value}
              aria-label={label}
              oninput={(e) => trial.set(c.name, +e.currentTarget.value)}
              onpointerup={() => letGo(c)}
              onpointercancel={() => letGo(c)}
              onblur={() => letGo(c)}
            />
          </label>
        {/if}
      {/each}
    </div>
    {#if shown.length || trial.motors.length || trial.screws.length}
      <dl class="mt-2 grid grid-cols-[1fr_auto] gap-x-2 gap-y-0.5 border-t border-line pt-2 text-[11px]">
        {#each shown as s (s.name)}
          <dt class="truncate text-ink-2">{s.label ?? s.name}</dt>
          <dd class="num font-mono">{s.kind === 'touch' ? (trial.sensors[s.name] ? 'yes' : 'no') : `${fmt(trial.sensors[s.name])} ${s.unit ?? ''}`}</dd>
        {/each}
        {#each trial.motors as m (m.name)}
          <dt class="truncate text-ink-2">{m.name}</dt>
          <dd class={['num font-mono', m.stalled && 'text-warn']}>{m.stalled ? 'stalled' : m.on ? `${fmt(m.speed)} ${m.unit}` : 'off'} · {fmt(m.torque)} {m.unit === 'rpm' ? 'N·m' : 'N'}</dd>
        {/each}
        {#each trial.screws as s (s.body)}
          <dt class="truncate text-ink-2">{s.body}</dt>
          <dd class={['num font-mono', s.state === 'yielded' && 'text-danger']}>{s.state === 'loose' ? `${fmt(s.gap)} mm to go` : s.state === 'out' ? 'out' : `${s.state === 'yielded' ? 'yielded · ' : ''}${fmt(s.clamp)} N`}</dd>
        {/each}
      </dl>
    {/if}
    {#if trial.motors.length}
      <button class="mt-2 flex w-full items-center justify-center gap-1.5 border border-danger bg-danger px-2 py-1.5 font-semibold text-white" aria-pressed={!trial.powered} onclick={() => trial.power(!trial.powered)} title="Cuts the power of every motor; brakes and self-locking drives hold">
        <OctagonX size={14} />{trial.powered ? 'Emergency stop' : 'Power cut: release'}
      </button>
    {/if}
  </section>
{/if}
