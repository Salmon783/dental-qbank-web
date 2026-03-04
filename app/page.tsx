'use client'

import { useEffect, useMemo, useState } from 'react'
import { supabase } from './lib/supabase'
import { getUserId } from './lib/user'

/** 设备ID：用于兑换码激活绑定（localStorage 持久化） */
function getDeviceId() {
  if (typeof window === 'undefined') return 'server'
  const key = 'dq_device_id'
  let id = localStorage.getItem(key)
  if (!id) {
    id = 'd_' + Math.random().toString(36).slice(2) + Date.now().toString(36)
    localStorage.setItem(key, id)
  }
  return id
}

type QuestionRow = {
  id: number
  module: string | null
  question: string
  A: string | null
  B: string | null
  C: string | null
  D: string | null
  E: string | null
  answer: string | null
  analysis: string | null
}

type ChoiceKey = 'A' | 'B' | 'C' | 'D' | 'E'
type Mode = 'all' | 'favorites' | 'wrongs'
type Order = 'seq' | 'rand'

function shuffle<T>(arr: T[]) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/** 分页把 questions 全部拉齐（Supabase 单次最多常见 1000 行） */
async function fetchAllQuestionsPaged(): Promise<QuestionRow[]> {
  const pageSize = 1000
  let from = 0
  let all: QuestionRow[] = []

  while (true) {
    const { data, error } = await supabase
      .from('questions')
      .select('id,module,question,A,B,C,D,E,answer,analysis')
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1)

    if (error) throw error
    if (!data || data.length === 0) break

    all = all.concat(data as QuestionRow[])
    if (data.length < pageSize) break

    from += pageSize
  }

  return all
}

export default function Home() {
  const userId = useMemo(() => getUserId(), [])
  const deviceId = useMemo(() => getDeviceId(), [])

  // 解锁态
  const [unlocked, setUnlocked] = useState(false)
  const [codeInput, setCodeInput] = useState('')
  const [unlockMsg, setUnlockMsg] = useState('')

  // 题库态
  const [allRows, setAllRows] = useState<QuestionRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [mode, setMode] = useState<Mode>('all')
  const [order, setOrder] = useState<Order>('seq')
  const [moduleFilter, setModuleFilter] = useState<string>('全部')

  const [favorites, setFavorites] = useState<Set<number>>(new Set())
  const [wrongs, setWrongs] = useState<Set<number>>(new Set())

  const [idx, setIdx] = useState(0)
  const [selected, setSelected] = useState<ChoiceKey | null>(null)
  const [submitted, setSubmitted] = useState(false)

  /** 1) 打开页面先校验该设备是否已解锁 */
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const { data, error } = await supabase.rpc('check_access', { p_device_id: deviceId })
      if (cancelled) return

      if (error) {
        setUnlocked(false)
        setUnlockMsg('校验失败：' + error.message)
        return
      }

      setUnlocked(!!data?.ok)
      if (!data?.ok) setUnlockMsg('')
    })()

    return () => {
      cancelled = true
    }
  }, [deviceId])

  /** 2) 只有解锁后才拉题库 + 收藏/错题（否则用户没解锁也能把题库拉到本地） */
  useEffect(() => {
    if (!unlocked) return

    let cancelled = false
    ;(async () => {
      try {
        setLoading(true)
        setError(null)

        // 题库 + 收藏 + 错题 并发
        const [qAll, fRes, wRes] = await Promise.all([
          fetchAllQuestionsPaged(),
          supabase.from('favorites').select('qid').eq('user_id', userId),
          supabase.from('wrongs').select('qid').eq('user_id', userId),
        ])

        if (cancelled) return

        setAllRows(qAll)

        if (fRes.error) throw fRes.error
        if (wRes.error) throw wRes.error

        setFavorites(new Set((fRes.data ?? []).map((x: any) => Number(x.qid))))
        setWrongs(new Set((wRes.data ?? []).map((x: any) => Number(x.qid))))

        setIdx(0)
        setSelected(null)
        setSubmitted(false)
      } catch (e: any) {
        if (cancelled) return
        setError(e?.message ?? String(e))
        setAllRows([])
      } finally {
        if (cancelled) return
        setLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [unlocked, userId])

  /** 模块下拉列表 */
  const modules = useMemo(() => {
    const s = new Set<string>()
    for (const r of allRows) if (r.module) s.add(r.module)
    return ['全部', ...Array.from(s).sort()]
  }, [allRows])

  /** 按模式/模块过滤 */
  const filteredRows = useMemo(() => {
    let base = allRows

    if (moduleFilter !== '全部') {
      base = base.filter((r) => r.module === moduleFilter)
    }

    if (mode === 'favorites') base = base.filter((r) => favorites.has(r.id))
    if (mode === 'wrongs') base = base.filter((r) => wrongs.has(r.id))

    return base
  }, [allRows, moduleFilter, mode, favorites, wrongs])

  /** 顺序/随机：随机会洗牌（切换 order 或筛选条件会重新生成顺序） */
  const rows = useMemo(() => {
    if (order === 'seq') return filteredRows
    return shuffle(filteredRows)
  }, [filteredRows, order])

  /** 筛选/顺序变化时：回到第1题 */
  useEffect(() => {
    setIdx(0)
    setSelected(null)
    setSubmitted(false)
  }, [mode, order, moduleFilter])

  /** idx 越界保护（例如切换筛选后题变少） */
  useEffect(() => {
    if (idx > rows.length - 1) setIdx(0)
  }, [rows.length, idx])

  const q = rows[idx]
  const correct = (q?.answer ?? '').trim().toUpperCase()
  const isCorrect = submitted && selected && correct && selected === correct

  const choices = useMemo(() => {
    if (!q) return []
    const arr: { key: ChoiceKey; text: string }[] = []
    if (q.A) arr.push({ key: 'A', text: q.A })
    if (q.B) arr.push({ key: 'B', text: q.B })
    if (q.C) arr.push({ key: 'C', text: q.C })
    if (q.D) arr.push({ key: 'D', text: q.D })
    if (q.E) arr.push({ key: 'E', text: q.E })
    return arr
  }, [q])

  /** 收藏切换 */
  async function toggleFavorite() {
    if (!q) return
    const qid = q.id
    const has = favorites.has(qid)

    if (has) {
      await supabase.from('favorites').delete().eq('user_id', userId).eq('qid', qid)
      const next = new Set(favorites)
      next.delete(qid)
      setFavorites(next)
    } else {
      await supabase.from('favorites').upsert({ user_id: userId, qid })
      const next = new Set(favorites)
      next.add(qid)
      setFavorites(next)
    }
  }

  /** 提交：答错写入 wrongs（去重由主键/unique 保证） */
  async function submit() {
    if (!q || !selected) return
    setSubmitted(true)

    if (correct && selected !== correct) {
      await supabase.from('wrongs').upsert({ user_id: userId, qid: q.id })
      const next = new Set(wrongs)
      next.add(q.id)
      setWrongs(next)
    }
  }

  function goPrev() {
    setIdx((v) => Math.max(0, v - 1))
  }
  function goNext() {
    setIdx((v) => Math.min(rows.length - 1, v + 1))
  }

  /** ============ 兑换码页面 ============ */
  if (!unlocked) {
    return (
      <main style={{ maxWidth: 560, margin: '0 auto', padding: 24, fontFamily: 'system-ui' }}>
        <h1 style={{ fontSize: 22, fontWeight: 800 }}>口腔规培题库（买断 39 元）</h1>
        <p style={{ color: '#666', lineHeight: 1.6 }}>
          付款后获得兑换码。每个兑换码默认仅限 <b>1 台设备</b> 激活（需要可改为2台）。
        </p>

        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 13, color: '#666' }}>设备识别码（自动生成）：</div>
          <div style={{ fontFamily: 'monospace', fontSize: 12, color: '#333' }}>{deviceId}</div>
        </div>

        <input
          value={codeInput}
          onChange={(e) => setCodeInput(e.target.value)}
          placeholder="输入兑换码，例如：DENTAL-8H3K2P"
          style={{ width: '100%', padding: 12, borderRadius: 10, border: '1px solid #ddd', marginTop: 14 }}
        />

        <button
          onClick={async () => {
            setUnlockMsg('')
            const { data, error } = await supabase.rpc('redeem_code', {
              p_code: codeInput,
              p_device_id: deviceId,
            })

            if (error) {
              setUnlockMsg('兑换失败：' + error.message)
              return
            }

            if (data?.ok) {
              setUnlocked(true)
              setUnlockMsg('激活成功 ✅')
            } else {
              setUnlockMsg(data?.message ?? '兑换失败')
            }
          }}
          style={{
            marginTop: 12,
            padding: '10px 14px',
            borderRadius: 10,
            border: '1px solid #111',
            background: '#111',
            color: '#fff',
            cursor: 'pointer',
            width: '100%',
          }}
        >
          激活
        </button>

        {unlockMsg ? (
          <div style={{ marginTop: 10, color: unlockMsg.includes('成功') ? '#1a7f37' : '#b42318' }}>{unlockMsg}</div>
        ) : null}

        <div style={{ marginTop: 18, color: '#666', fontSize: 13, lineHeight: 1.6 }}>
          购买方式：微信/支付宝转账 39 元 → 把截图发给我 → 我发你兑换码。
        </div>
      </main>
    )
  }

  /** ============ 解锁后：刷题页面 ============ */

  if (loading) {
    return (
      <main style={{ maxWidth: 900, margin: '0 auto', padding: 24, fontFamily: 'system-ui' }}>
        <h1 style={{ fontSize: 22, fontWeight: 800 }}>题库加载中…</h1>
        <div style={{ color: '#666' }}>首次会分页拉取全部题库，请稍等。</div>
      </main>
    )
  }

  if (error) {
    return (
      <main style={{ maxWidth: 900, margin: '0 auto', padding: 24, fontFamily: 'system-ui' }}>
        <h1 style={{ fontSize: 22, fontWeight: 800 }}>加载失败</h1>
        <div style={{ color: '#b42318', whiteSpace: 'pre-wrap' }}>{error}</div>
      </main>
    )
  }

  return (
    <main style={{ maxWidth: 920, margin: '0 auto', padding: 24, fontFamily: 'system-ui' }}>
      <h1 style={{ fontSize: 24, fontWeight: 900 }}>口腔规培题库 · 刷题</h1>

      {/* 控制条 */}
      <div style={{ display: 'grid', gap: 10, marginTop: 12, padding: 12, border: '1px solid #eee', borderRadius: 14 }}>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <label>
            模式：
            <select value={mode} onChange={(e) => setMode(e.target.value as Mode)} style={sel()}>
              <option value="all">全部</option>
              <option value="favorites">收藏题</option>
              <option value="wrongs">错题本</option>
            </select>
          </label>

          <label>
            科目：
            <select value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)} style={sel()}>
              {modules.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>

          <label>
            顺序：
            <select value={order} onChange={(e) => setOrder(e.target.value as Order)} style={sel()}>
              <option value="seq">顺序</option>
              <option value="rand">随机</option>
            </select>
          </label>

          <div style={{ marginLeft: 'auto', color: '#666', alignSelf: 'center' }}>
            总题：{allRows.length} ｜当前：{rows.length} ｜收藏 {favorites.size} ｜错题 {wrongs.size}
          </div>
        </div>
      </div>

      {!q ? (
        <p style={{ marginTop: 14, color: '#666' }}>当前筛选下没有题（换“模式/科目”试试）</p>
      ) : (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 16, color: '#666' }}>
            <div>
              <b>进度：</b>
              {idx + 1} / {rows.length}
              {q.module ? <span style={{ marginLeft: 10 }}>｜{q.module}</span> : null}
            </div>
            <div>
              <b>题号：</b>#{q.id}
            </div>
          </div>

          <div style={{ border: '1px solid #eee', borderRadius: 14, padding: 16, marginTop: 12 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ fontSize: 17, lineHeight: 1.7, flex: 1, whiteSpace: 'pre-wrap' }}>{q.question}</div>
              <button onClick={toggleFavorite} style={btn()}>
                {favorites.has(q.id) ? '★ 已收藏' : '☆ 收藏'}
              </button>
            </div>

            <div style={{ display: 'grid', gap: 10, marginTop: 14 }}>
              {choices.map((c) => {
                const picked = selected === c.key
                const showRight = submitted && correct === c.key
                const showWrong = submitted && picked && correct && c.key !== correct

                let border = '1px solid #ddd'
                let bg = '#fff'
                if (picked) {
                  border = '1px solid #888'
                  bg = '#f6f6f6'
                }
                if (showRight) {
                  border = '1px solid #1a7f37'
                  bg = '#e8f6ed'
                }
                if (showWrong) {
                  border = '1px solid #b42318'
                  bg = '#fdecec'
                }

                return (
                  <button
                    key={c.key}
                    onClick={() => {
                      setSelected(c.key)
                      setSubmitted(false)
                    }}
                    style={{
                      textAlign: 'left',
                      padding: '12px 12px',
                      borderRadius: 12,
                      border,
                      background: bg,
                      cursor: 'pointer',
                    }}
                  >
                    <b style={{ marginRight: 8 }}>{c.key}.</b>
                    <span style={{ whiteSpace: 'pre-wrap' }}>{c.text}</span>
                  </button>
                )
              })}
            </div>

            <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
              <button onClick={goPrev} disabled={idx === 0} style={btn()}>
                上一题
              </button>
              <button onClick={goNext} disabled={idx === rows.length - 1} style={btn()}>
                下一题
              </button>
              <div style={{ flex: 1 }} />
              <button onClick={submit} disabled={!selected || submitted} style={btnPrimary()}>
                提交
              </button>
            </div>

            {submitted && (
              <div style={{ marginTop: 14, padding: 12, borderRadius: 12, background: '#fafafa', border: '1px solid #eee' }}>
                <div>
                  <b>正确答案：</b> {correct || '—'}{' '}
                  {selected ? (
                    <span style={{ marginLeft: 10, fontWeight: 700, color: isCorrect ? '#1a7f37' : '#b42318' }}>
                      {isCorrect ? '答对 ✅' : '答错 ❌（已加入错题本）'}
                    </span>
                  ) : null}
                </div>
                <div style={{ marginTop: 8, whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
                  <b>解析：</b> {q.analysis ?? '—'}
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </main>
  )
}

function sel(): React.CSSProperties {
  return { marginLeft: 6, padding: '6px 10px', borderRadius: 10, border: '1px solid #ddd' }
}
function btn(): React.CSSProperties {
  return { padding: '10px 14px', borderRadius: 12, border: '1px solid #ddd', background: '#fff', cursor: 'pointer' }
}
function btnPrimary(): React.CSSProperties {
  return { padding: '10px 14px', borderRadius: 12, border: '1px solid #111', background: '#111', color: '#fff', cursor: 'pointer' }
}