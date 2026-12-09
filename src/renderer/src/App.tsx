import { useCallback, useEffect, useState } from 'react'
import type { AppInfo, CheckStatus, SelfTestResult } from '@shared/types'

interface NavItem {
  key: string
  label: string
  stage: string
}

const NAV: NavItem[] = [
  { key: 'overview', label: '概览', stage: 'M0' },
  { key: 'profiles', label: '配置', stage: 'M2' },
  { key: 'proxies', label: '代理', stage: 'M3' },
  { key: 'logs', label: '日志', stage: 'M4' },
  { key: 'settings', label: '设置', stage: 'M4' }
]

const STATUS_STYLE: Record<CheckStatus, string> = {
  pass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  fail: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  skip: 'bg-slate-500/15 text-slate-300 border-slate-500/30'
}

const STATUS_TEXT: Record<CheckStatus, string> = {
  pass: '通过',
  fail: '失败',
  skip: '跳过'
}

function Card({
  title,
  extra,
  children
}: {
  title: string
  extra?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section className="rounded-xl border border-ink-700 bg-ink-900/60 p-4">
      <header className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-medium text-slate-200">{title}</h2>
        {extra}
      </header>
      {children}
    </section>
  )
}

function Badge({ status }: { status: CheckStatus }): React.JSX.Element {
  return (
    <span
      className={`inline-flex min-w-12 justify-center rounded-md border px-2 py-0.5 text-xs ${STATUS_STYLE[status]}`}
    >
      {STATUS_TEXT[status]}
    </span>
  )
}

function Button({
  children,
  onClick,
  disabled
}: {
  children: React.ReactNode
  onClick: () => void
  disabled?: boolean
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="rounded-md border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs text-sky-200 transition hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {children}
    </button>
  )
}

function PathRow({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="flex items-start gap-3 py-1.5 text-xs">
      <span className="w-20 shrink-0 text-slate-500">{label}</span>
      <span className="break-all font-mono text-slate-300">{value}</span>
    </div>
  )
}

export default function App(): React.JSX.Element {
  const [active, setActive] = useState('overview')
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [logText, setLogText] = useState('')
  const [selfTest, setSelfTest] = useState<SelfTestResult | null>(null)
  const [testing, setTesting] = useState(false)

  const refreshLog = useCallback(async () => {
    setLogText(await window.hhc.readLogTail(200))
  }, [])

  useEffect(() => {
    window.hhc.getAppInfo().then(setInfo)
    refreshLog()
  }, [refreshLog])

  const runTest = useCallback(async () => {
    setTesting(true)
    try {
      setSelfTest(await window.hhc.runSelfTest())
      await refreshLog()
    } finally {
      setTesting(false)
    }
  }, [refreshLog])

  const openDir = useCallback(async (target: 'userData' | 'log') => {
    await window.hhc.openDir(target)
  }, [])

  const current = NAV.find((item) => item.key === active)

  return (
    <div className="flex h-full">
      <aside className="flex w-52 shrink-0 flex-col border-r border-ink-800 bg-ink-900/80">
        <div className="px-4 py-4">
          <div className="text-sm font-semibold tracking-wide text-slate-100">HHC Clash</div>
          <div className="mt-0.5 font-mono text-xs text-slate-500">v{info?.version ?? '—'}</div>
        </div>
        <nav className="flex flex-col gap-1 px-2">
          {NAV.map((item) => {
            const isActive = item.key === active
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActive(item.key)}
                className={`flex items-center justify-between rounded-lg px-3 py-2 text-left text-sm transition ${
                  isActive
                    ? 'bg-sky-500/15 text-sky-200'
                    : 'text-slate-400 hover:bg-ink-800 hover:text-slate-200'
                }`}
              >
                <span>{item.label}</span>
                <span className="font-mono text-[10px] text-slate-600">{item.stage}</span>
              </button>
            )
          })}
        </nav>
        <div className="mt-auto px-4 py-3 text-[11px] leading-relaxed text-slate-600">
          {info?.platform} {info?.arch}
          <br />
          {info?.isPackaged ? '打包运行' : '开发模式'}
        </div>
      </aside>

      <main className="flex-1 overflow-y-auto p-5">
        <div className="mb-4 flex items-baseline gap-3">
          <h1 className="text-base font-semibold text-slate-100">{current?.label}</h1>
          <span className="font-mono text-xs text-slate-600">{current?.stage} 阶段</span>
        </div>

        {active !== 'overview' ? (
          <div className="rounded-xl border border-dashed border-ink-700 p-8 text-center text-sm text-slate-500">
            「{current?.label}」在 {current?.stage} 阶段实现
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-4">
              <Card title="内核">
                <div className="text-sm text-slate-400">未接入</div>
                <div className="mt-1 text-xs text-slate-600">M1 阶段启动 mihomo 并探活</div>
              </Card>
              <Card title="系统代理">
                <div className="text-sm text-slate-400">未接入</div>
                <div className="mt-1 text-xs text-slate-600">M3 阶段写注册表并刷新</div>
              </Card>
            </div>

            <Card title="运行信息">
              <div className="grid grid-cols-2 gap-x-6">
                <PathRow label="版本" value={info?.version ?? '—'} />
                <PathRow label="平台" value={`${info?.platform ?? '—'} ${info?.arch ?? ''}`} />
                <PathRow label="Electron" value={info?.electron ?? '—'} />
                <PathRow label="Node" value={info?.node ?? '—'} />
                <PathRow label="Chromium" value={info?.chrome ?? '—'} />
                <PathRow label="运行模式" value={info?.isPackaged ? '打包' : '开发'} />
              </div>
            </Card>

            <Card
              title="目录"
              extra={
                <div className="flex gap-2">
                  <Button onClick={() => openDir('userData')}>打开数据目录</Button>
                  <Button onClick={() => openDir('log')}>打开日志目录</Button>
                </div>
              }
            >
              <PathRow label="数据" value={info?.userDataDir ?? '—'} />
              <PathRow label="日志" value={info?.logFile ?? '—'} />
            </Card>

            <Card
              title="自检"
              extra={
                <Button onClick={runTest} disabled={testing}>
                  {testing ? '检查中…' : '运行自检'}
                </Button>
              }
            >
              {selfTest ? (
                <div className="flex flex-col gap-1">
                  <div className="mb-1 flex items-center gap-2 text-xs text-slate-400">
                    <Badge status={selfTest.ok ? 'pass' : 'fail'} />
                    <span>报告：</span>
                    <span className="break-all font-mono text-slate-300">
                      {selfTest.reportPath}
                    </span>
                  </div>
                  {selfTest.checks.map((check) => (
                    <div
                      key={check.name}
                      className="flex items-start gap-3 rounded-lg px-2 py-1.5 hover:bg-ink-800/50"
                    >
                      <Badge status={check.status} />
                      <span className="w-32 shrink-0 text-xs text-slate-300">{check.name}</span>
                      <span className="break-all font-mono text-xs text-slate-500">
                        {check.detail}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-slate-500">
                  检查数据目录、日志目录、端口占用。启动参数加 --selftest 可无界面自检。
                </div>
              )}
            </Card>

            <Card
              title="应用日志"
              extra={
                <Button onClick={refreshLog}>刷新</Button>
              }
            >
              <pre className="max-h-64 overflow-auto rounded-lg bg-ink-950 p-3 font-mono text-[11px] leading-relaxed text-slate-400">
                {logText || '暂无日志'}
              </pre>
            </Card>
          </div>
        )}
      </main>
    </div>
  )
}
