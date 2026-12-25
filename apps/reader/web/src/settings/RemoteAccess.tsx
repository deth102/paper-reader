/*
 * Mục "Dùng trên iPad" trong Cài đặt (chỉ hiện trên máy tính): bật cổng cho iPad, trạng thái Tailscale,
 * mã QR kèm mã ghép nối 6 số, danh sách máy đã ghép nối.
 */
import { useEffect, useState } from "preact/hooks";
import { encode } from "uqr";
import { dateLocale, t } from "../../../shared/i18n.ts";
import type { RemoteDevice, RemoteInfo, RemoteNetwork } from "../../../shared/types.ts";
import { api } from "../api.ts";
import { onServerEvent } from "../events.ts";
import { rich } from "../i18n.tsx";
import { Icon } from "../Icon.tsx";
import { showToast } from "../store.ts";
import { copyText, Spinner } from "../ui.tsx";
import { formatRelative } from "../util.ts";
import { Field, Toggle } from "./fields.tsx";

/** Mã QR vẽ bằng SVG: mỗi dải ô đen liền nhau trên một hàng là một đoạn của path. */
export function QrCode({ text, size = 176 }: { text: string; size?: number }) {
  const qr = encode(text, { ecc: "M", border: 2 });
  let d = "";
  qr.data.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      let w = 1;
      while (row[x + w]) w++;
      d += `M${x} ${y}h${w}v1h-${w}z`;
      x += w - 1;
    }
  });
  return (
    <svg class="qr" role="img" aria-label={t("Mã QR của địa chỉ {text}", { text })} viewBox={`0 0 ${qr.size} ${qr.size}`} width={size} height={size} shape-rendering="crispEdges">
      <rect width={qr.size} height={qr.size} fill="#fff" />
      <path d={d} fill="#1d1d1b" />
    </svg>
  );
}

function formatLeft(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function TailscaleBox({ info }: { info: RemoteInfo }) {
  const ts = info.tailscale;
  if (info.network === "lan") {
    return (
      <div class="status-box remote-net is-warn">
        <Icon name="triangle-exclamation-point" size={18} />
        <div>
          {rich(
            t(
              "<b>Kết nối trong mạng LAN không được mã hóa.</b> Chỉ dùng khi máy tính và iPad cùng một mạng tin cậy (ví dụ mạng nhà). Mạng trường, Wi‑Fi công cộng hay khi iPad dùng 3G/4G thì chọn Tailscale.",
            ),
          )}
        </div>
      </div>
    );
  }
  if (ts.ip) {
    return (
      <div class="status-box remote-net is-ok">
        <Icon name="circle-check" size={18} />
        <div>
          <div>
            {ts.name
              ? rich(t("<b>Tailscale đang chạy</b> · địa chỉ của máy này: <ip/> (<name/>)."), { ip: () => <code>{ts.ip}</code>, name: () => <code>{ts.name}</code> })
              : rich(t("<b>Tailscale đang chạy</b> · địa chỉ của máy này: <ip/>."), { ip: () => <code>{ts.ip}</code> })}
          </div>
          <div>{t("iPad cài Tailscale và đăng nhập cùng tài khoản là mở được, dù đang ở Wi‑Fi lab hay 3G/4G. Kết nối có mã hóa.")}</div>
        </div>
      </div>
    );
  }
  if (ts.installed) {
    const login = ts.state === "NeedsLogin" || ts.state === "NeedsMachineAuth";
    return (
      <div class="status-box remote-net is-warn">
        <Icon name="triangle-exclamation-point" size={18} />
        <div>
          {login
            ? rich(
                t(
                  "<b>Tailscale chưa đăng nhập.</b> Mở Tailscale (biểu tượng ở khay hệ thống, góc phải dưới màn hình), đăng nhập và bấm Connect. Mục này tự nhận ra trong khoảng nửa phút.",
                ),
              )
            : rich(
                t(
                  "<b>Tailscale chưa chạy.</b> Mở Tailscale (biểu tượng ở khay hệ thống, góc phải dưới màn hình), đăng nhập và bấm Connect. Mục này tự nhận ra trong khoảng nửa phút.",
                ),
              )}
        </div>
      </div>
    );
  }
  return (
    <div class="status-box remote-net">
      <Icon name="info" size={18} />
      <div>
        <div>
          {rich(
            t(
              "<b>Chưa cài Tailscale.</b> Tailscale nối máy tính và iPad thành một mạng riêng có mã hóa, miễn phí cho cá nhân, dùng được cả khi hai máy ở hai mạng khác nhau (mạng LAN của trường, Wi‑Fi lab, 3G/4G).",
            ),
          )}
        </div>
        <ol class="remote-steps">
          <li>
            {rich(t("Trên máy tính: tải Tailscale cho Windows tại <link>tailscale.com/download</link>, cài rồi đăng nhập (bằng tài khoản Google, Microsoft hoặc GitHub)."), {
              link: (c) => (
                <a href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer">
                  {c}
                </a>
              ),
            })}
          </li>
          <li>{rich(t("Trên iPad: cài app <b>Tailscale</b> từ App Store, đăng nhập <b>cùng tài khoản</b>."))}</li>
          <li>{t("Bật Tailscale trên cả hai máy. Mục này tự nhận ra trong khoảng nửa phút.")}</li>
        </ol>
        <div>{t("Máy tính nối mạng của trường thì nên hỏi bộ phận IT xem có được cài phần mềm VPN không.")}</div>
      </div>
    </div>
  );
}

function PairingCard({ info, now, onNewCode, busy }: { info: RemoteInfo; now: number; onNewCode(): void; busy: boolean }) {
  if (info.error) {
    return (
      <div class="status-box remote-error is-bad">
        <Icon name="circle-exclamation-point" size={18} />
        <div>{info.error}</div>
      </div>
    );
  }
  if (!info.listening) {
    return (
      <div class="status-box">
        <Spinner /> <span>{t("Đang mở cổng cho iPad…")}</span>
      </div>
    );
  }
  const primary = info.urls[0];
  const others = info.urls.slice(1);
  const lockedUntil = info.lockedUntil ? Date.parse(info.lockedUntil) : 0;
  const locked = lockedUntil > now;
  const left = info.codeExpiresAt ? Date.parse(info.codeExpiresAt) - now : 0;
  const copy = async (url: string) => showToast((await copyText(url)) ? t("Đã chép địa chỉ.") : t("Không chép được."), { timeout: 2000 });
  return (
    <div class="pair-card">
      {primary && <QrCode text={primary.url} />}
      <ol class="pair-steps">
        <li>
          <div>{t("Trên iPad, mở Camera rồi quét mã QR, hoặc gõ địa chỉ này vào Safari:")}</div>
          {primary ? (
            <div class="pair-url">
              <code>{primary.url}</code>
              <button class="btn is-small" onClick={() => void copy(primary.url)}>
                <Icon name="copy" size={14} /> {t("Chép")}
              </button>
            </div>
          ) : (
            <div class="pair-meta">{t("Chưa có địa chỉ để mở.")}</div>
          )}
          {others.length > 0 && (
            <div class="pair-meta">
              {t("Hoặc:")}{" "}
              {others.map((u, i) => (
                <span key={u.url}>
                  {i > 0 && ", "}
                  <code>{u.url}</code>
                </span>
              ))}
            </div>
          )}
        </li>
        <li>
          <div>{t("Nhập mã ghép nối trên iPad:")}</div>
          {locked ? (
            <div class="pair-locked" role="status">
              {t("Nhập sai quá nhiều lần: ghép nối tạm khóa đến {time}.", {
                time: new Date(lockedUntil).toLocaleTimeString(dateLocale(), { hour: "2-digit", minute: "2-digit" }),
              })}
            </div>
          ) : info.code ? (
            <div class="pair-code" aria-label={t("Mã ghép nối {code}", { code: info.code.split("").join(" ") })}>
              {info.code.slice(0, 3)} {info.code.slice(3)}
            </div>
          ) : null}
          <div class="pair-meta">
            {!locked && left > 0 && <span>{t("Mã tự đổi sau {time}; mỗi mã dùng được một lần.", { time: formatLeft(left) })} </span>}
            <button class="btn is-small" disabled={busy} onClick={onNewCode}>
              <Icon name="refresh-cw" size={14} /> {locked ? t("Mở khóa, đổi mã") : t("Đổi mã")}
            </button>
          </div>
        </li>
      </ol>
    </div>
  );
}

function DeviceList({ devices, onRevoke }: { devices: RemoteDevice[]; onRevoke(device: RemoteDevice): void }) {
  return (
    <ul class="device-list">
      {devices.map((d) => (
        <li key={d.id}>
          <Icon name={/iPhone|Android/.test(d.name) ? "smartphone" : "tablet"} size={18} />
          <div class="device-text">
            <b>{d.name}</b>
            <span>{t("Ghép nối {date} · dùng gần nhất {when}", { date: new Date(d.createdAt).toLocaleDateString(dateLocale()), when: formatRelative(d.lastSeen) })}</span>
          </div>
          <button class="btn is-small" onClick={() => onRevoke(d)}>
            {t("Thu hồi")}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function RemoteAccessSection() {
  const [info, setInfo] = useState<RemoteInfo | null>(null);
  const [busy, setBusy] = useState(false);
  // Công tắc hiện ngay lựa chọn vừa bấm trong lúc chờ máy chủ (không nhảy về trạng thái cũ rồi mới đổi).
  const [pendingEnabled, setPendingEnabled] = useState<boolean | null>(null);
  const [portDraft, setPortDraft] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const apply = (next: RemoteInfo) => {
    setInfo(next);
    setPortDraft(String(next.port));
  };
  const load = async () => {
    try {
      apply(await api.remoteInfo());
    } catch (error) {
      showToast((error as Error).message, { kind: "error" });
    }
  };
  const run = async (action: () => Promise<RemoteInfo>) => {
    setBusy(true);
    try {
      apply(await action());
    } catch (error) {
      showToast((error as Error).message, { kind: "error" });
      void load();
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load();
    // Máy vừa ghép nối, bị thu hồi, Tailscale vừa bật...: máy chủ báo qua sự kiện "remote".
    return onServerEvent((event) => {
      if (event.type === "remote") void load();
    });
  }, []);

  // Đồng hồ đếm ngược của mã; hết hạn (hoặc hết khóa) thì hỏi máy chủ mã mới.
  const deadline = info?.lockedUntil ?? info?.codeExpiresAt;
  useEffect(() => {
    if (!deadline) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [deadline]);
  useEffect(() => {
    if (deadline && Date.parse(deadline) <= now) void load();
  }, [deadline && Date.parse(deadline) <= now]);

  if (!info) return <Spinner label={t("Đang tải")} />;

  const savePort = () => {
    const port = Number(portDraft);
    if (port === info.port) return;
    void run(() => api.configureRemote({ port }));
  };

  return (
    <>
      <Field
        label={t("Dùng trên iPad")}
        help={t("AI vẫn chạy trên máy tính này, iPad chỉ hiện giao diện; câu hỏi vẫn trừ vào gói Claude/ChatGPT như bình thường. Máy tính phải bật, không ngủ, và Paper Reader phải đang chạy.")}
      >
        <Toggle
          id="set-remote"
          checked={pendingEnabled ?? info.enabled}
          disabled={busy}
          label={t("Cho iPad mở Paper Reader qua mạng")}
          onChange={(enabled) => {
            setPendingEnabled(enabled);
            void run(() => api.configureRemote({ enabled })).finally(() => setPendingEnabled(null));
          }}
        />
      </Field>
      <Field
        label={t("Kết nối qua")}
        htmlFor="set-remote-network"
        help={
          info.network === "tailscale"
            ? t("App chỉ nhận kết nối qua Tailscale: máy khác trong mạng LAN của trường không chạm tới được Paper Reader.")
            : t("App nhận kết nối từ mọi mạng của máy tính (vẫn phải ghép nối bằng mã).")
        }
      >
        <select
          id="set-remote-network"
          class="select"
          value={info.network}
          disabled={busy}
          onChange={(e) => void run(() => api.configureRemote({ network: (e.target as HTMLSelectElement).value as RemoteNetwork }))}
        >
          <option value="tailscale">{t("Chỉ qua Tailscale (khuyên dùng)")}</option>
          <option value="lan">{t("Cả mạng LAN (máy tính và iPad cùng một mạng)")}</option>
        </select>
      </Field>
      <TailscaleBox info={info} />
      {info.enabled && <PairingCard info={info} now={now} busy={busy} onNewCode={() => void run(() => api.newRemoteCode())} />}
      {info.devices.length > 0 && (
        <Field label={t("Máy đã ghép nối")} help={t("Thu hồi thì máy đó phải nhập mã mới vào lại được.")}>
          <DeviceList
            devices={info.devices}
            onRevoke={(device) =>
              void run(async () => {
                const next = await api.revokeRemoteDevice(device.id);
                showToast(t("Đã thu hồi {name}.", { name: device.name }));
                return next;
              })
            }
          />
        </Field>
      )}
      {info.enabled && (
        <p class="set-help remote-tips">
          {rich(
            t(
              "Lần đầu bật, nếu Windows hỏi về tường lửa thì bấm <b>Cho phép</b> (ở chế độ Tailscale, app chỉ nghe ở địa chỉ Tailscale nên cho phép cả mạng công cộng cũng an toàn). Để máy tính không ngủ: Cài đặt Windows → Hệ thống → Nguồn → Màn hình và chế độ ngủ.",
            ),
          )}
        </p>
      )}
      <Field label={t("Cổng")} htmlFor="set-remote-port" help={t("Chỉ cần đổi khi cổng này bị chương trình khác dùng.")}>
        <input
          id="set-remote-port"
          class="input is-port"
          inputMode="numeric"
          value={portDraft}
          disabled={busy}
          onInput={(e) => setPortDraft((e.target as HTMLInputElement).value.replace(/\D/g, "").slice(0, 5))}
          onBlur={savePort}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
      </Field>
    </>
  );
}
