/*
 * Trạng thái Claude Code: tìm thấy chưa, đăng nhập bằng gì, hạn mức đã dùng bao nhiêu.
 * Hiện ở trang Cài đặt (đầy đủ), chân cây thư mục (gọn) và khung Trợ lý AI (một dòng).
 */
import { Icon } from "../Icon.tsx";
import { appStatus, useStore } from "../store.ts";
import { openSettings } from "../workspace.ts";

function planName(subscription?: string): string {
  return subscription ? subscription.charAt(0).toUpperCase() + subscription.slice(1) : "";
}

function percent(value?: number): string {
  return value === undefined ? "" : `${Math.round(value * 100)}%`;
}

/** Claude Code đang đăng nhập bằng API key (bị tính tiền theo API). */
function usesApiKey(auth?: { authMethod?: string }): boolean {
  return !!auth?.authMethod && auth.authMethod !== "claude.ai";
}

export function ClaudeStatus() {
  const status = useStore(appStatus);
  if (!status) return <div class="status-box">Đang kiểm tra Claude Code…</div>;
  const { claude, auth } = status;
  if (!claude.found) {
    return (
      <div class="status-box is-bad">
        <Icon name="circle-exclamation-point" size={18} />
        <div>
          <b>Chưa tìm thấy Claude Code.</b> Cài extension <i>Claude Code</i> cho VS Code (hoặc Claude Code CLI), đăng nhập bằng tài khoản Claude rồi bấm
          “Kiểm tra lại”. Nếu đã cài ở chỗ khác, điền đường dẫn tới chương trình <code>claude</code> ở mục Nâng cao bên dưới.
        </div>
      </div>
    );
  }
  const plan = planName(auth?.subscriptionType);
  const bad = auth?.loggedIn === false;
  const warn = usesApiKey(auth);
  return (
    <div class={`status-box ${bad ? "is-bad" : warn ? "is-warn" : "is-ok"}`}>
      <Icon name={bad || warn ? "triangle-exclamation-point" : "circle-check"} size={18} />
      <div>
        <div>
          <b>Claude Code {claude.version?.split(" ")[0] ?? ""}</b> · tìm thấy qua {claude.source}.
        </div>
        {bad && (
          <div>
            Chưa đăng nhập: mở Claude Code (trong VS Code hoặc gõ <code>claude</code> trong terminal) và đăng nhập.
          </div>
        )}
        {auth?.loggedIn && !warn && <div>Đăng nhập bằng tài khoản Claude{plan ? ` (gói ${plan})` : ""}: câu hỏi trừ vào hạn mức của gói, không tính tiền theo API.</div>}
        {auth?.loggedIn && warn && (
          <div>
            Claude Code đang đăng nhập bằng <b>{auth.authMethod}</b> (API key / Console): câu hỏi sẽ <b>bị tính tiền theo API</b>. Muốn dùng gói Claude, chạy{" "}
            <code>claude auth login</code> và chọn đăng nhập bằng tài khoản Claude.
          </div>
        )}
        <div class="status-path">{claude.path}</div>
      </div>
    </div>
  );
}

/** Chân cây thư mục: gói Claude và hạn mức 5 giờ. */
export function PlanFooter() {
  const status = useStore(appStatus);
  if (!status) return null;
  if (!status.claude.found || status.auth?.loggedIn === false) {
    return (
      <button class="plan-foot is-bad" onClick={openSettings}>
        <Icon name="circle-exclamation-point" size={15} />
        <span>{status.claude.found ? "Claude Code chưa đăng nhập" : "Chưa tìm thấy Claude Code"}</span>
      </button>
    );
  }
  if (usesApiKey(status.auth)) {
    return (
      <button class="plan-foot is-warn" onClick={openSettings} title="Câu hỏi sẽ bị tính tiền theo API">
        <Icon name="triangle-exclamation-point" size={15} />
        <span>Đang dùng API key (tính tiền)</span>
      </button>
    );
  }
  const plan = planName(status.auth?.subscriptionType);
  const used = status.rateLimit?.fiveHour?.utilization;
  return (
    <div class="plan-foot" title="Câu hỏi được tính vào hạn mức gói Claude của bạn, không tính tiền theo API.">
      <div>
        <b>Claude Code</b>
        {plan ? ` · gói ${plan}` : ""}
      </div>
      {used !== undefined ? (
        <>
          <div>Hạn mức 5 giờ đã dùng {percent(used)}</div>
          <div class="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used * 100)} aria-label="Hạn mức 5 giờ đã dùng">
            <span style={{ width: `${Math.min(100, Math.round(used * 100))}%` }} />
          </div>
        </>
      ) : (
        <div>Hạn mức hiện sau câu hỏi đầu tiên</div>
      )}
    </div>
  );
}

/** Một dòng trong khung Trợ lý AI. */
export function PlanBadge() {
  const status = useStore(appStatus);
  if (!status) return null;
  if (!status.claude.found) return <span class="badge is-bad">Chưa tìm thấy Claude Code</span>;
  if (status.auth && !status.auth.loggedIn) return <span class="badge is-bad">Claude Code chưa đăng nhập</span>;
  if (usesApiKey(status.auth)) {
    return (
      <span class="badge is-warn" title="Claude Code đang đăng nhập bằng API key: câu hỏi sẽ bị tính tiền theo API.">
        <Icon name="triangle-exclamation-point" size={13} /> Đang dùng API key (tính tiền)
      </span>
    );
  }
  const rl = status.rateLimit;
  const plan = planName(status.auth?.subscriptionType);
  return (
    <span class="badge" title="Câu hỏi được tính vào hạn mức gói Claude của bạn, không tính tiền theo API.">
      Gói Claude{plan ? ` ${plan}` : ""}
      {rl?.fiveHour && ` · 5 giờ: ${percent(rl.fiveHour.utilization)}`}
      {rl?.sevenDay && ` · 7 ngày: ${percent(rl.sevenDay.utilization)}`}
    </span>
  );
}
