/*
 * Khối dựng trang Cài đặt: mục (Section), dòng cài đặt (Field), công tắc (Toggle).
 */
import type { ComponentChildren } from "preact";
import { Icon } from "../Icon.tsx";

export function Section({ icon, title, children, id }: { icon: Parameters<typeof Icon>[0]["name"]; title: string; children: ComponentChildren; id: string }) {
  return (
    <section class="set-section" aria-labelledby={id}>
      <h2 id={id}>
        <Icon name={icon} size={17} /> {title}
      </h2>
      <div class="set-body">{children}</div>
    </section>
  );
}

export function Field({ label, help, children, htmlFor }: { label: string; help?: ComponentChildren; children: ComponentChildren; htmlFor?: string }) {
  return (
    <div class="set-field">
      <label class="set-label" for={htmlFor}>
        {label}
      </label>
      <div class="set-control">
        {children}
        {help && <p class="set-help">{help}</p>}
      </div>
    </div>
  );
}

export function Toggle({ id, checked, onChange, label, disabled }: { id: string; checked: boolean; onChange(value: boolean): void; label: string; disabled?: boolean }) {
  return (
    <label class="toggle" for={id}>
      <input id={id} type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
      <span class="toggle-track" aria-hidden="true">
        <span class="toggle-thumb" />
      </span>
      <span>{label}</span>
    </label>
  );
}
