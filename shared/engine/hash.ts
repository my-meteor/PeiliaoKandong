/**
 * 轻量文本指纹。
 *
 * 用途：判断用户是否修改了配料文字，以及本地任务的去重。
 * FNV-1a 32 位实现，只用于界面状态判断，不作为安全哈希或密码学用途。
 */
export function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(16);
  return ('00000000' + hex).slice(-8);
}
