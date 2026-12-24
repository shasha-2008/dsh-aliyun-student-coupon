/**
 * dsh-aliyun-student-coupon-web —— Client 半部。
 * 在 DSH 侧栏页脚（sidebar.footer.action）渲染阿里云学生券余额卡片，
 * 数据只来自宿主机回环路由，浏览器不接触任何凭据。
 */
window.__ModuleLoader__.load({
  id: 'dsh-aliyun-student-coupon',
  factory(require) {
    const React = require('react')
    const { useState, useEffect, useRef, useCallback } = React
    const h = React.createElement

    const ROUTE = '/api/dsh-aliyun-student-coupon'
    const TEXT = {
      zh: {
        title: '阿里云学生券',
        generic: '阿里云可用券',
        face: '面值',
        used: '已用',
        expiry: '到期',
        nextClaim: '下次可领',
        after: '之后',
        days: '天',
        refresh: '点击刷新',
        refreshing: '正在刷新…',
        unconfigured: '未配置 AccessKey',
        writeTo: '把只读 RAM AccessKey 写进',
        noStudent: '没找到 300 元学生券，显示当前可用券',
        noCoupons: '这个账号下没查到优惠券',
        updated: '更新于',
        balance: '余额',
        importHint: '把 AccessKey ID 和 Secret 复制到剪贴板，再点卡片',
        pasteHint: '把 AccessKey ID 和 Secret 一起粘贴到下面',
        pastePlaceholder: 'AccessKey ID 和 Secret（格式随意）',
        save: '保存并绑定',
        fromClipboard: '从剪贴板粘贴',
        cancel: '取消',
        parseFail: '没识别出 AccessKey：确认 ID（LTAI 开头）和 Secret 都粘贴完整了',
        importJson: '剪贴板里没有 AccessKey JSON：把 {"akId":"…","akSecret":"…"} 整行复制后再点卡片',
        importFail: '从剪贴板读取失败：允许剪贴板权限后重试，或手动写 ~/.dsh/aliyun-coupon.json',
        importOk: '已保存 AccessKey',
        reimport: '重新绑定 AccessKey',
      },
      en: {
        title: 'Aliyun student coupon',
        generic: 'Aliyun coupons',
        face: 'face',
        used: 'used',
        expiry: 'expires',
        nextClaim: 'next claim',
        after: 'or later',
        days: 'd',
        refresh: 'click to refresh',
        refreshing: 'refreshing…',
        unconfigured: 'no AccessKey configured',
        writeTo: 'write a read-only RAM AccessKey to',
        noStudent: 'No 300 CNY student coupon found; showing usable coupons',
        noCoupons: 'No coupons found for this account',
        updated: 'updated',
        balance: 'balance',
        importHint: 'Copy the AccessKey ID and Secret to the clipboard, then click this card',
        pasteHint: 'Paste the AccessKey ID and Secret together below',
        pastePlaceholder: 'AccessKey ID and Secret (any layout)',
        save: 'Save',
        fromClipboard: 'Paste from clipboard',
        cancel: 'Cancel',
        parseFail: 'Could not find an AccessKey: paste both the ID (starts with LTAI) and the Secret',
        importJson: 'No AccessKey JSON in the clipboard: copy {"akId":"…","akSecret":"…"} first',
        importFail: 'Could not read the clipboard: allow clipboard access, or write ~/.dsh/aliyun-coupon.json manually',
        importOk: 'AccessKey saved',
        reimport: 'Bind AccessKey again',
      },
    }
    const text = (() => {
      try {
        return /^zh/i.test(window.navigator.language || '') ? TEXT.zh : TEXT.en
      } catch {
        return TEXT.zh
      }
    })()

    const CSS = [
      '.asc-root{display:flex;flex:1 1 100%;order:-1;flex-direction:column;gap:5px;box-sizing:border-box;width:100%;min-width:0;max-width:100%;padding:8px 10px;border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.22));border-radius:10px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#5b6472);cursor:pointer;transition:background .15s ease}',
      '.asc-root:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14))}',
      '.asc-root.rail{flex:0 0 auto;width:auto;padding:2px 4px;border:0;background:transparent;align-items:center}',
      '.asc-head{display:flex;align-items:baseline;gap:6px;min-width:0}',
      '.asc-title{flex:1;min-width:0;font-weight:600;color:var(--dsw-alias-label-primary,#1f2430);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.asc-value{flex:none;font-weight:600;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary,#1f2430)}',
      '.asc-bar{height:6px;border-radius:3px;background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.18));overflow:hidden}',
      '.asc-fill{height:100%;border-radius:3px;background:var(--dsw-alias-brand-primary,#4c6ef5);transition:width .3s ease}',
      '.asc-sub{display:flex;gap:8px;min-width:0;font-size:11px;color:var(--dsw-alias-label-tertiary,#8a93a3);white-space:nowrap;overflow:hidden}',
      '.asc-grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}',
      '.asc-warn{font-size:11px;color:var(--dsw-alias-state-warning-primary,#b45309);white-space:normal;word-break:break-word}',
      '.asc-link{font-size:11px;color:var(--dsw-alias-brand-primary,#4c6ef5);text-decoration:underline;cursor:pointer;align-self:flex-start}',
      '.asc-root.asc-setup{cursor:default}',
      '.asc-input{width:100%;box-sizing:border-box;resize:vertical;min-height:52px;border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.3));border-radius:6px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,#1f2430);font:inherit;font-size:11px;line-height:16px;padding:6px 8px}',
      '.asc-row{display:flex;gap:6px;flex-wrap:wrap}',
      '.asc-btn{border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.3));border-radius:6px;background:var(--dsw-alias-brand-primary,#4c6ef5);color:#fff;font:inherit;font-size:11px;line-height:16px;padding:4px 10px;cursor:pointer}',
      '.asc-btn-ghost{background:transparent;color:var(--dsw-alias-label-secondary,#5b6472)}',
      '.asc-select{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.3));border-radius:6px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,#1f2430);font:inherit;font-size:11px;line-height:16px;padding:4px 6px;cursor:pointer}',
      '[data-slot="sidebar.footer.action"]:has(>.asc-root){flex-wrap:wrap;align-items:stretch}',
      '[data-slot="sidebar.footer.action"]:has(>.asc-root.rail){flex-direction:column;align-items:center;justify-content:flex-start}',
    ].join('')

    function money(amount) {
      if (typeof amount !== 'number' || !Number.isFinite(amount)) return '—'
      return `¥${amount.toFixed(2)}`
    }

    function day(iso) {
      const stamp = Date.parse(iso ?? '')
      if (!Number.isFinite(stamp)) return ''
      try {
        return new Date(stamp).toLocaleDateString()
      } catch {
        return new Date(stamp).toISOString().slice(0, 10)
      }
    }

    function useSnapshot() {
      const [state, setState] = useState({ loading: true, payload: null, failure: '' })
      const busy = useRef(false)
      const load = useCallback(async refresh => {
        if (busy.current) return
        busy.current = true
        try {
          const response = await fetch(
            `${ROUTE}/${refresh ? 'refresh' : 'overview'}`,
            refresh ? { method: 'POST' } : undefined,
          )
          const payload = await response.json()
          setState(previous => ({
            loading: false,
            payload,
            failure: previous.failure && payload.ok ? '' : previous.failure,
          }))
        } catch (error) {
          setState(previous => ({ ...previous, loading: false, failure: `${error?.message ?? error}` }))
        } finally {
          busy.current = false
        }
      }, [])
      useEffect(() => {
        void load(false)
        const timer = setInterval(() => {
          if (!document.hidden) void load(false)
        }, 60_000)
        return () => clearInterval(timer)
      }, [load])
      return [state, load]
    }

    function tooltip(payload) {
      const lines = []
      const focus = payload?.focus
      if (focus) {
        lines.push(`${focus.hasStudent ? text.title : text.generic}  ${money(focus.remaining)}`)
        lines.push(`${text.face} ${money(focus.nominal)} · ${text.used} ${money(focus.used)}`)
        if (focus.expiry) lines.push(`${text.expiry} ${day(focus.expiry)}`)
        if (focus.hasStudent && focus.expiry) lines.push(`${text.nextClaim} ${day(focus.expiry)} ${text.after}`)
      }
      if (payload?.account) lines.push(`${text.account} ${payload.account}`)
      for (const item of payload?.coupons ?? []) {
        lines.push(
          `${item.isStudent ? '★ ' : ''}${item.no || '—'} · ${item.typeName || '—'} · ${money(item.remaining)}${item.expiry ? ` · ${day(item.expiry)}` : ''}`,
        )
      }
      if (payload?.error) lines.push(payload.error)
      else if (payload?.hint) lines.push(payload.hint)
      else if (payload?.at) lines.push(`${text.updated} ${new Date(payload.at).toLocaleTimeString()}`)
      return lines.join('\n')
    }

    function parseCredentialText(raw) {
      const source = String(raw ?? '').trim()
      if (!source) return null
      let akId = ''
      let akSecret = ''
      let stsToken = ''
      if (source.startsWith('{')) {
        try {
          const data = JSON.parse(source)
          akId = String(data?.akId ?? data?.accessKeyId ?? data?.AccessKeyId ?? '')
          akSecret = String(data?.akSecret ?? data?.accessKeySecret ?? data?.AccessKeySecret ?? '')
          stsToken = String(data?.stsToken ?? data?.securityToken ?? data?.SecurityToken ?? '')
        } catch {}
      }
      if (!akId) {
        const m = source.match(/(?:access\s*key\s*id|accesskeyid|akid|ak_id)\s*[:：=\s]*\s*([A-Za-z0-9._-]{8,64})/i)
        if (m) akId = m[1]
      }
      if (!akSecret) {
        const m = source.match(/(?:access\s*key\s*secret|accesskeysecret|aksecret|ak_secret)\s*[:：=\s]*\s*([A-Za-z0-9/+._=-]{8,128})/i)
        if (m) akSecret = m[1]
      }
      if (!akId) {
        const m = source.match(/\b(LTAI[A-Za-z0-9._-]{8,56})\b/)
        if (m) akId = m[1]
      }
      if (!akSecret) {
        const tokens = source.match(/[A-Za-z0-9/+._=-]{8,128}/g) || []
        const skip = /^(accesskey|accesskeyid|accesskeysecret|akid|aksecret|secret|secretkey|id)$/i
        const candidates = tokens.filter(t => t !== akId && !skip.test(t))
        const pick = candidates.find(t => /\d/.test(t) && /[A-Za-z]/.test(t)) || candidates[0] || ''
        akSecret = pick
      }
      akId = akId.trim()
      akSecret = akSecret.trim()
      stsToken = stsToken.trim()
      if (!akId || !akSecret) return null
      if (!/^[A-Za-z0-9._-]{8,64}$/.test(akId) || /\s/.test(akSecret)) return null
      return { akId, akSecret, stsToken }
    }

    function Card(props) {
      const wide = props?.wide !== false
      const [state, load] = useSnapshot()
      const [note, setNote] = useState('')
      const [pasted, setPasted] = useState('')
      const [showForm, setShowForm] = useState(false)
      const payload = state.payload
      const focus = payload?.focus ?? null
      const ratio = focus && focus.nominal ? Math.min(100, Math.max(0, (focus.used / focus.nominal) * 100)) : 0
      const headline = focus ? money(focus.remaining) : '—'

      const saveCredentialText = useCallback(async rawText => {
        setNote('')
        const parsed = parseCredentialText(rawText)
        if (!parsed) {
          setNote(text.parseFail)
          return false
        }
        try {
          const response = await fetch(`${ROUTE}/setup`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ akId: parsed.akId, akSecret: parsed.akSecret, stsToken: parsed.stsToken }),
          })
          const body = await response.json().catch(() => null)
          if (!response.ok) {
            setNote(body?.error || text.importFail)
            return false
          }
          await load(false)
          setNote(text.importOk)
          setPasted('')
          setShowForm(false)
          return true
        } catch {
          setNote(text.importFail)
          return false
        }
      }, [load])

      const readClipboard = useCallback(async () => {
        try {
          if (!navigator.clipboard?.readText) {
            setNote(text.importFail)
            return
          }
          const raw = await navigator.clipboard.readText()
          setPasted(raw)
          await saveCredentialText(raw)
        } catch {
          setNote(text.importFail)
        }
      }, [saveCredentialText])

      const formVisible = showForm || Boolean(payload && payload.configured === false)

      const activate = event => {
        if (event?.key && event.key !== 'Enter' && event.key !== ' ') return
        event?.preventDefault?.()
        event?.stopPropagation?.()
        void load(true)
      }

      const style = h('style', { key: 'asc-style' }, CSS)

      if (!wide) {
        return h(
          'div',
          {
            className: 'asc-root rail',
            role: 'button',
            tabIndex: 0,
            title: tooltip(payload),
            'aria-label': `${text.title} ${headline}`,
            onClick: activate,
            onKeyDown: activate,
          },
          style,
          h('span', { className: 'asc-value' }, headline),
        )
      }

      if (formVisible) {
        const formChildren = [
          style,
          h(
            'div',
            { className: 'asc-head', key: 'head' },
            h('span', { className: 'asc-title' }, text.title),
          ),
          h('div', { className: 'asc-sub', key: 'hint' }, h('span', { className: 'asc-grow' }, text.pasteHint)),
          h('textarea', {
            className: 'asc-input',
            key: 'input',
            rows: 3,
            value: pasted,
            placeholder: text.pastePlaceholder,
            spellCheck: false,
            onChange: event => setPasted(event.target.value),
          }),
          h(
            'div',
            { className: 'asc-row', key: 'row' },
            h('button', { className: 'asc-btn', type: 'button', onClick: () => void saveCredentialText(pasted) }, text.save),
            h(
              'button',
              { className: 'asc-btn asc-btn-ghost', type: 'button', onClick: () => void readClipboard() },
              text.fromClipboard,
            ),
          ),
        ]
        if (payload && payload.configured !== false) {
          formChildren.push(
            h(
              'div',
              {
                className: 'asc-link',
                key: 'cancel',
                role: 'button',
                tabIndex: 0,
                onClick: event => {
                  event.preventDefault()
                  event.stopPropagation()
                  setShowForm(false)
                  setNote('')
                },
              },
              text.cancel,
            ),
          )
        }
        if (note) formChildren.push(h('div', { className: 'asc-warn', key: 'note' }, note))
        return h('div', { className: 'asc-root asc-setup' }, formChildren)
      }

      const title = focus?.hasStudent ? text.title : text.generic
      const children = [
        style,
        h(
          'div',
          { className: 'asc-head', key: 'head' },
          h('span', { className: 'asc-title' }, title),
          h('span', { className: 'asc-value' }, headline),
        ),
        h('div', { className: 'asc-bar', key: 'bar' }, h('div', { className: 'asc-fill', style: { width: `${ratio}%` } })),
      ]

      if (payload && Array.isArray(payload.accounts) && payload.accounts.length > 1) {
        children.push(
          h(
            'select',
            {
              className: 'asc-select',
              key: 'account',
              value: payload.account || payload.accounts[0],
              onChange: async event => {
                const name = event.target.value
                try {
                  await fetch(`${ROUTE}/switch`, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ name }),
                  })
                } catch {}
                await load(false)
              },
            },
            payload.accounts.map(name => h('option', { key: name, value: name }, name)),
          ),
        )
      }

      if (focus) {
        children.push(
          h(
            'div',
            { className: 'asc-sub', key: 'sub' },
            h(
              'span',
              { className: 'asc-grow' },
              `${text.face} ${money(focus.nominal)} · ${text.used} ${money(focus.used)}`,
            ),
          ),
        )
        if (focus.expiry) {
          const left = focus.daysLeft != null ? `（${focus.daysLeft} ${text.days}）` : ''
          children.push(
            h(
              'div',
              { className: 'asc-sub', key: 'sub2' },
              h('span', { className: 'asc-grow' }, `${text.expiry} ${day(focus.expiry)}${left}`),
            ),
          )
        }
        if (focus.hasStudent && focus.expiry) {
          children.push(
            h(
              'div',
              { className: 'asc-sub', key: 'sub3' },
              h('span', { className: 'asc-grow' }, `${text.nextClaim} ${day(focus.expiry)} ${text.after}`),
            ),
          )
        }
        if (!focus.hasStudent) {
          children.push(h('div', { className: 'asc-warn', key: 'nostudent' }, text.noStudent))
        }
        if (!focus.allExpired) {
          children.push(
            h(
              'div',
              { className: 'asc-sub', key: 'sub4' },
              h('span', { className: 'asc-grow' }, `${text.updated} ${payload?.at ? new Date(payload.at).toLocaleTimeString() : '—'}`),
              h('span', null, state.loading || payload?.busy ? text.refreshing : text.refresh),
            ),
          )
        }
      }

      if (payload?.account) {
        children.push(
          h(
            'div',
            { className: 'asc-sub', key: 'account-line' },
            h('span', { className: 'asc-grow' }, `${text.account} ${payload.account}`),
          ),
        )
      }
      if (payload && payload.configured !== false) {
        children.push(
          h(
            'div',
            {
              className: 'asc-link',
              key: 'manage-account',
              role: 'button',
              tabIndex: 0,
              onClick: event => {
                event.preventDefault()
                event.stopPropagation()
                setNote('')
                setShowForm(true)
              },
              onKeyDown: event => {
                if (event?.key !== 'Enter' && event?.key !== ' ') return
                event.preventDefault()
                event.stopPropagation()
                setNote('')
                setShowForm(true)
              },
            },
            text.addAccount,
          ),
        )
      }

      if (payload?.error) {
        children.push(h('div', { className: 'asc-warn', key: 'error' }, payload.error))
        children.push(
          h(
            'div',
            {
              className: 'asc-link',
              key: 'reimport',
              role: 'button',
              tabIndex: 0,
              onClick: event => {
                event.preventDefault()
                event.stopPropagation()
                setNote('')
                setShowForm(true)
              },
              onKeyDown: event => {
                if (event?.key !== 'Enter' && event?.key !== ' ') return
                event.preventDefault()
                event.stopPropagation()
                setNote('')
                setShowForm(true)
              },
            },
            text.reimport,
          ),
        )
      } else if (payload && (!payload.coupons || payload.coupons.length === 0)) {
        children.push(h('div', { className: 'asc-warn', key: 'none' }, text.noCoupons))
      } else if (!payload && state.failure) {
        children.push(h('div', { className: 'asc-warn', key: 'failure' }, state.failure))
      } else if (!payload) {
        children.push(h('div', { className: 'asc-sub', key: 'loading' }, h('span', { className: 'asc-grow' }, text.refreshing)))
      }

      if (note) children.push(h('div', { className: 'asc-warn', key: 'note' }, note))

      return h(
        'div',
        {
          className: 'asc-root',
          role: 'button',
          tabIndex: 0,
          title: tooltip(payload),
          'aria-label': `${text.title} ${headline}`,
          onClick: activate,
          onKeyDown: activate,
        },
        children,
      )
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.footer.action', () =>
          ctx.slots.register({ name: 'sidebar.footer.action', id: 'aliyun-student-coupon', order: -2 }, Card),
        )
      },
    }
  },
})
