import { Icon, type IconName } from '../icons';

export function Empty(p: { icon: IconName; text: string }) {
  return (
    <div class="k-empty">
      <Icon name={p.icon} size={32} />
      <p>{p.text}</p>
    </div>
  );
}
