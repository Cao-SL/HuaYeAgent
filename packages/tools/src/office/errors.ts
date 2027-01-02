/** 文件损坏、加了密、不是这种格式、超出上限。message 可以直接给用户和模型看 */
export class DocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocumentError';
  }
}
