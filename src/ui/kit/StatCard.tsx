import { Icon, type IconName } from '../icons';

export function StatCard(p: { label: string; value: string; hint?: string; tone?: 'green' | 'coral' | 'blue' | 'purple'; icon?: IconName }) {
  return (
    <div class={`k-stat${p.tone ? ' tone-' + p.tone : ''}`}>
      {p.icon ? (
        <span class="k-stat-icon">
          <Icon name={p.icon} />
        </span>
      ) : null}
      <div class="k-stat-body">
        <div class="k-stat-label">{p.label}</div>
        <div class="k-stat-value">{p.value}</div>
        {p.hint ? <div class="k-stat-hint">{p.hint}</div> : null}
      </div>
    </div>
  );
}
