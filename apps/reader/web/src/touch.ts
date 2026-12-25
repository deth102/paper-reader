/*
 * Máy dùng cảm ứng là chính (iPad, điện thoại): không có chuột để rê, không có chuột phải.
 * Giao diện dựa vào đây để luôn hiện các nút vốn chỉ hiện khi rê chuột, và để phân biệt
 * Apple Pencil (vẽ) với ngón tay (cuộn trang). Trên máy tính giao diện giữ nguyên.
 * CSS dùng đúng các điều kiện này (styles.css, mục "Cảm ứng" và "Màn hình dọc").
 */
import { useEffect, useState } from "preact/hooks";

export const TOUCH_QUERY = "(hover: none) and (pointer: coarse)";
/** iPad dựng đứng (hay cửa sổ hẹp): các cột bên thành ngăn kéo. */
export const NARROW_QUERY = "(max-width: 960px)";

function mediaList(query: string): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query) : null;
}

export function matchesMedia(query: string): boolean {
  return mediaList(query)?.matches ?? false;
}

/** Máy cảm ứng (đọc ngay lúc gọi, dùng trong mã không phải component). */
export function isTouchFirst(): boolean {
  return matchesMedia(TOUCH_QUERY);
}

export function useMedia(query: string): boolean {
  const [value, setValue] = useState(() => matchesMedia(query));
  useEffect(() => {
    const list = mediaList(query);
    if (!list) return;
    const update = () => setValue(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return value;
}

export function useTouchFirst(): boolean {
  return useMedia(TOUCH_QUERY);
}

export function useNarrow(): boolean {
  return useMedia(NARROW_QUERY);
}

/**
 * iPad, iPhone: Safari tự phóng to cả trang khi chạm vào ô nhập có chữ nhỏ hơn 16px (ví dụ ô chữ
 * viết trên PDF, cỡ chữ theo tỉ lệ trang), rồi trong khung PDF không chụm ra được vì app giữ thao
 * tác chụm. `maximum-scale=1` tắt việc tự phóng to đó; từ iOS 10 Safari vẫn cho người dùng tự chụm
 * để phóng to trang. Chỉ làm trên iOS: trình duyệt khác hiểu đó là cấm phóng to.
 */
export function stopIosFocusZoom(): void {
  const ua = navigator.userAgent;
  // iPadOS báo mình là "Macintosh"; máy Mac thật không có màn cảm ứng.
  const ios = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 0);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!ios || !meta || meta.content.includes("maximum-scale")) return;
  meta.content = `${meta.content}, maximum-scale=1`;
}
