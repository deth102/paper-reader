/*
 * Trạng thái các chương trình AI: Claude Code (gói Claude) và Codex (gói ChatGPT): tìm thấy chưa, đăng nhập bằng gì,
 * hạn mức đã dùng bao nhiêu (Claude Code báo được, Codex thì không).
 * Hiện ở trang Cài đặt (đầy đủ), chân cây thư mục (gọn) và khung Trợ lý AI (một dòng); hai chỗ sau theo model đang chọn.
 */
import { t } from "../../../shared/i18n.ts";
import type { AppStatus } from "../../../shared/types.ts";
import { rich } from "../i18n.tsx";
import { Icon } from "../Icon.tsx";
import { providerFor } from "../models.tsx";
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

/** Model đang chọn chạy bằng Codex. */
function codexSelected(status: AppStatus): boolean {
  return providerFor(status, status.settings.model) === "codex";
}

export function ClaudeStatus() {
  const status = useStore(appStatus);
  if (!status) return <div class="status-box claude-status">{t("Đang kiểm tra Claude Code…")}</div>;
  const { claude, auth } = status;
  if (!claude.found) {
    return (
      <div class="status-box claude-status is-bad">
        <Icon name="circle-exclamation-point" size={18} />
        <div>
          {status.remote
            ? rich(
                t(
                  "<b>Chưa tìm thấy Claude Code trên máy tính.</b> Cài extension <i>Claude Code</i> cho VS Code (hoặc Claude Code CLI) trên máy tính, đăng nhập bằng tài khoản Claude rồi bấm “Kiểm tra lại”. Đường dẫn tới chương trình chỉ đổi được ngay trên máy tính.",
                ),
              )
            : rich(
                t(
                  "<b>Chưa tìm thấy Claude Code.</b> Cài extension <i>Claude Code</i> cho VS Code (hoặc Claude Code CLI), đăng nhập bằng tài khoản Claude rồi bấm “Kiểm tra lại”. Nếu đã cài ở chỗ khác, điền đường dẫn tới chương trình <code>claude</code> ở mục Nâng cao bên dưới.",
                ),
              )}
        </div>
      </div>
    );
  }
  const plan = planName(auth?.subscriptionType);
  const bad = auth?.loggedIn === false;
  const warn = usesApiKey(auth);
  return (
    <div class={`status-box claude-status ${bad ? "is-bad" : warn ? "is-warn" : "is-ok"}`}>
      <Icon name={bad || warn ? "triangle-exclamation-point" : "circle-check"} size={18} />
      <div>
        <div>
          <b>Claude Code {claude.version?.split(" ")[0] ?? ""}</b> · {t("tìm thấy qua {source}.", { source: t(claude.source ?? "") })}
        </div>
        {bad && (
          <div>{rich(t("Chưa đăng nhập: mở Claude Code (trong VS Code hoặc gõ <code>claude</code> trong terminal) và đăng nhập."))}</div>
        )}
        {auth?.loggedIn && !warn && (
          <div>
            {plan
              ? t("Đăng nhập bằng tài khoản Claude (gói {plan}): câu hỏi trừ vào hạn mức của gói, không tính tiền theo API.", { plan })
              : t("Đăng nhập bằng tài khoản Claude: câu hỏi trừ vào hạn mức của gói, không tính tiền theo API.")}
          </div>
        )}
        {auth?.loggedIn && warn && (
          <div>
            {rich(
              t(
                "Claude Code đang đăng nhập bằng <method/> (API key / Console): câu hỏi sẽ <b>bị tính tiền theo API</b>. Muốn dùng gói Claude, chạy <code>claude auth login</code> và chọn đăng nhập bằng tài khoản Claude.",
              ),
              { method: () => <b>{auth.authMethod}</b> },
            )}
          </div>
        )}
        {claude.path && <div class="status-path">{claude.path}</div>}
      </div>
    </div>
  );
}

/** Codex (không bắt buộc): dùng hạn mức của gói ChatGPT. */
export function CodexStatus() {
  const status = useStore(appStatus);
  if (!status) return <div class="status-box codex-status">{t("Đang kiểm tra Codex…")}</div>;
  const codex = status.codex;
  if (!codex?.found) {
    return (
      <div class="status-box codex-status">
        <Icon name="info" size={18} />
        <div>
          {status.remote
            ? rich(
                t(
                  "<b>Chưa tìm thấy Codex trên máy tính</b> (không bắt buộc). Muốn hỏi bằng gói ChatGPT: cài extension <i>Codex</i> của OpenAI cho VS Code (hoặc Codex CLI) trên máy tính, đăng nhập bằng tài khoản ChatGPT rồi bấm “Kiểm tra lại”. Đường dẫn tới chương trình chỉ đổi được ngay trên máy tính.",
                ),
              )
            : rich(
                t(
                  "<b>Chưa tìm thấy Codex</b> (không bắt buộc). Muốn hỏi bằng gói ChatGPT: cài extension <i>Codex</i> của OpenAI cho VS Code (hoặc Codex CLI), đăng nhập bằng tài khoản ChatGPT rồi bấm “Kiểm tra lại”. Nếu đã cài ở chỗ khác, điền đường dẫn tới chương trình <code>codex</code> ở mục Nâng cao bên dưới.",
                ),
              )}
        </div>
      </div>
    );
  }
  const auth = codex.auth;
  const bad = auth?.loggedIn === false;
  const warn = auth?.method === "api-key";
  return (
    <div class={`status-box codex-status ${bad ? "is-bad" : warn ? "is-warn" : "is-ok"}`}>
      <Icon name={bad || warn ? "triangle-exclamation-point" : "circle-check"} size={18} />
      <div>
        <div>
          <b>Codex {codex.version?.replace(/^codex-cli\s*/i, "") ?? ""}</b> · {t("tìm thấy qua {source}.", { source: t(codex.source ?? "") })}
        </div>
        {bad && (
          <div>{rich(t("Chưa đăng nhập: mở Codex trong VS Code (hoặc chạy <code>codex login</code> trong terminal) và đăng nhập bằng tài khoản ChatGPT."))}</div>
        )}
        {auth?.loggedIn && auth.method === "chatgpt" && (
          <div>
            {t("Đăng nhập bằng tài khoản ChatGPT: câu hỏi trừ vào hạn mức Codex của gói, không tính tiền theo API.")}
            {codex.models.length ? ` ${t("Chọn model Codex ({n} model) ở ô chọn model.", { n: codex.models.length })}` : ""}
          </div>
        )}
        {auth?.loggedIn && warn && (
          <div>
            {rich(
              t(
                "Codex đang đăng nhập bằng <b>API key</b>: câu hỏi sẽ <b>bị tính tiền theo API</b>. Muốn dùng gói ChatGPT, chạy <code>codex login</code> và chọn đăng nhập bằng tài khoản ChatGPT.",
              ),
            )}
          </div>
        )}
        {auth?.loggedIn && auth.method === "other" && <div>{t("Codex đã đăng nhập.")}</div>}
        {!auth && <div>{t("Chưa đọc được trạng thái đăng nhập của Codex.")}</div>}
        {codex.path && <div class="status-path">{codex.path}</div>}
      </div>
    </div>
  );
}

/** Chân cây thư mục khi model đang chọn là của Codex. */
function CodexFooter({ status }: { status: AppStatus }) {
  const codex = status.codex;
  if (!codex?.found || codex.auth?.loggedIn === false) {
    return (
      <button class="plan-foot is-bad" onClick={openSettings}>
        <Icon name="circle-exclamation-point" size={15} />
        <span>{codex?.found ? t("Codex chưa đăng nhập") : t("Chưa tìm thấy Codex")}</span>
      </button>
    );
  }
  if (codex.auth?.method === "api-key") {
    return (
      <button class="plan-foot is-warn" onClick={openSettings} title={t("Câu hỏi sẽ bị tính tiền theo API")}>
        <Icon name="triangle-exclamation-point" size={15} />
        <span>{t("Codex dùng API key (tính tiền)")}</span>
      </button>
    );
  }
  return (
    <div class="plan-foot" title={t("Câu hỏi được tính vào hạn mức Codex của gói ChatGPT, không tính tiền theo API.")}>
      <div>{rich(t("<b>Codex</b> · gói ChatGPT"))}</div>
      <div>{t("Codex không báo hạn mức đã dùng")}</div>
    </div>
  );
}

/** Chân cây thư mục: gói của chương trình đang dùng và (với Claude) hạn mức 5 giờ. */
export function PlanFooter() {
  const status = useStore(appStatus);
  if (!status) return null;
  if (codexSelected(status)) return <CodexFooter status={status} />;
  if (!status.claude.found || status.auth?.loggedIn === false) {
    return (
      <button class="plan-foot is-bad" onClick={openSettings}>
        <Icon name="circle-exclamation-point" size={15} />
        <span>{status.claude.found ? t("Claude Code chưa đăng nhập") : t("Chưa tìm thấy Claude Code")}</span>
      </button>
    );
  }
  if (usesApiKey(status.auth)) {
    return (
      <button class="plan-foot is-warn" onClick={openSettings} title={t("Câu hỏi sẽ bị tính tiền theo API")}>
        <Icon name="triangle-exclamation-point" size={15} />
        <span>{t("Đang dùng API key (tính tiền)")}</span>
      </button>
    );
  }
  const plan = planName(status.auth?.subscriptionType);
  const used = status.rateLimit?.fiveHour?.utilization;
  return (
    <div class="plan-foot" title={t("Câu hỏi được tính vào hạn mức gói Claude của bạn, không tính tiền theo API.")}>
      <div>
        <b>Claude Code</b>
        {plan ? ` · ${t("gói {plan}", { plan })}` : ""}
      </div>
      {used !== undefined ? (
        <>
          <div>{t("Hạn mức 5 giờ đã dùng {percent}", { percent: percent(used) })}</div>
          <div class="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used * 100)} aria-label={t("Hạn mức 5 giờ đã dùng")}>
            <span style={{ width: `${Math.min(100, Math.round(used * 100))}%` }} />
          </div>
        </>
      ) : (
        <div>{t("Hạn mức hiện sau câu hỏi đầu tiên")}</div>
      )}
    </div>
  );
}

/** Một dòng trong khung Trợ lý AI, theo model đang chọn. */
export function PlanBadge() {
  const status = useStore(appStatus);
  if (!status) return null;
  if (codexSelected(status)) {
    const codex = status.codex;
    if (!codex?.found) return <span class="badge is-bad">{t("Chưa tìm thấy Codex")}</span>;
    if (codex.auth && !codex.auth.loggedIn) return <span class="badge is-bad">{t("Codex chưa đăng nhập")}</span>;
    if (codex.auth?.method === "api-key") {
      return (
        <span class="badge is-warn" title={t("Codex đang đăng nhập bằng API key: câu hỏi sẽ bị tính tiền theo API.")}>
          <Icon name="triangle-exclamation-point" size={13} /> {t("Codex dùng API key (tính tiền)")}
        </span>
      );
    }
    return (
      <span class="badge" title={t("Câu hỏi được tính vào hạn mức Codex của gói ChatGPT, không tính tiền theo API. Codex không báo hạn mức đã dùng.")}>
        {t("Codex · gói ChatGPT")}
      </span>
    );
  }
  if (!status.claude.found) return <span class="badge is-bad">{t("Chưa tìm thấy Claude Code")}</span>;
  if (status.auth && !status.auth.loggedIn) return <span class="badge is-bad">{t("Claude Code chưa đăng nhập")}</span>;
  if (usesApiKey(status.auth)) {
    return (
      <span class="badge is-warn" title={t("Claude Code đang đăng nhập bằng API key: câu hỏi sẽ bị tính tiền theo API.")}>
        <Icon name="triangle-exclamation-point" size={13} /> {t("Đang dùng API key (tính tiền)")}
      </span>
    );
  }
  const rl = status.rateLimit;
  const plan = planName(status.auth?.subscriptionType);
  return (
    <span class="badge" title={t("Câu hỏi được tính vào hạn mức gói Claude của bạn, không tính tiền theo API.")}>
      {plan ? t("Gói Claude {plan}", { plan }) : t("Gói Claude")}
      {rl?.fiveHour && ` · ${t("5 giờ: {percent}", { percent: percent(rl.fiveHour.utilization) })}`}
      {rl?.sevenDay && ` · ${t("7 ngày: {percent}", { percent: percent(rl.sevenDay.utilization) })}`}
    </span>
  );
}
