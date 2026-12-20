/** Lỗi do yêu cầu không hợp lệ: thông báo được hiển thị nguyên văn cho người dùng. */
export class RequestError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
