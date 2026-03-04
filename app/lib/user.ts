// 给“未登录用户”生成一个本地 userId，用来存收藏/错题
export function getUserId() {
  if (typeof window === 'undefined') return 'server'

  const key = 'dental_qbank_user_id'
  let id = localStorage.getItem(key)
  if (!id) {
    id = crypto.randomUUID()
    localStorage.setItem(key, id)
  }
  return id
}