import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AppInfo,
  AppSettings,
  AppSettingsPatch,
  AppTheme,
  AppUpdateSnapshot,
  CheckStatus,
  ConnectionsSnapshot,
  CoreLogEntry,
  CoreState,
  CoreStatus,
  ProfileMeta,
  ProfileSnapshot,
  ProxiesSnapshot,
  ProxyMode,
  SelfTestResult,
  SystemProxySnapshot,
  TrafficSample
} from '@shared/types'

interface NavItem {
  key: string
  label: string
}

const NAV: NavItem[] = [
  { key: 'overview', label: '概览' },
  { key: 'profiles', label: '配置' },
  { key: 'proxies', label: '代理' },
  { key: 'connections', label: '连接' },
  { key: 'logs', label: '日志' },
  { key: 'settings', label: '设置' }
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

const CORE_STATUS_STYLE: Record<CoreStatus, string> = {
  stopped: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
  starting: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  running: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  stopping: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  crashed: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  unavailable: 'bg-rose-500/15 text-rose-300 border-rose-500/30'
}

const CORE_STATUS_TEXT: Record<CoreStatus, string> = {
  stopped: '已停止',
  starting: '启动中',
  running: '运行中',
  stopping: '停止中',
  crashed: '异常',
  unavailable: '内核缺失'
}

const CORE_STATUS_HINT: Partial<Record<CoreStatus, string>> = {
  stopped: '点击「启动」运行内核',
  starting: '正在启动内核并探活…',
  stopping: '正在停止内核…',
  crashed: '内核进程异常退出',
  unavailable: '未找到内核可执行文件'
}

const MODE_OPTIONS: Array<{ value: ProxyMode; label: string }> = [
  { value: 'rule', label: '规则' },
  { value: 'global', label: '全局' },
  { value: 'direct', label: '直连' }
]

const THEME_OPTIONS: Array<{ value: AppTheme; label: string; hint: string }> = [
  { value: 'dark', label: '暗色', hint: '深蓝灰' },
  { value: 'warm', label: '暖色', hint: '深棕暖调' },
  { value: 'light', label: '浅色', hint: '白底浅灰' }
]

function applyTheme(theme: AppTheme): void {
  document.documentElement.dataset.theme = theme
}

const SOURCE_TEXT: Record<ProfileMeta['source'], string> = {
  file: '本地文件',
  url: '订阅',
  builtin: '内置示例'
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function logLevelClass(level: CoreLogEntry['level']): string {
  if (level === 'error') return 'text-rose-400'
  if (level === 'warn') return 'text-amber-400'
  if (level === 'debug') return 'text-slate-500'
  return 'text-sky-400'
}

function shortenLogText(text: string): string {
  // 去掉 mihomo stdout 里重复的长 ISO 时间与 level 前缀
  return text
    .replace(/^time="[^"]+"\s+level=\w+\s+msg="/, '')
    .replace(/"$/, '')
    .trim() || text
}

function formatDelay(delay: number | null | undefined): string {
  if (delay == null || delay <= 0) return '—'
  return `${delay} ms`
}

// Surge 风格：≤100 绿，≤300 黄，更高红
function delayColorClass(delay: number | null | undefined): string {
  if (delay == null || delay <= 0) return 'text-slate-500'
  if (delay <= 100) return 'text-emerald-400'
  if (delay <= 300) return 'text-amber-400'
  return 'text-rose-400'
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let size = value
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index++
  }
  return `${size >= 10 || index === 0 ? size.toFixed(0) : size.toFixed(1)} ${units[index]}`
}

function formatRate(value: number): string {
  return `${formatBytes(value)}/s`
}

function TrafficChart({ samples }: { samples: TrafficSample[] }): React.JSX.Element {
  const width = 560
  const height = 88
  const max = Math.max(1, ...samples.flatMap((item) => [item.up, item.down]))
  const toPoints = (key: 'up' | 'down'): string => {
    if (samples.length === 0) return ''
    return samples
      .map((item, index) => {
        const x = samples.length === 1 ? width : (index / (samples.length - 1)) * width
        const y = height - (item[key] / max) * (height - 6) - 3
        return `${x},${y}`
      })
      .join(' ')
  }
  const downStroke =
    typeof window !== 'undefined'
      ? getComputedStyle(document.documentElement).getPropertyValue('--accent-line').trim() || '#38bdf8'
      : '#38bdf8'
  const upStroke =
    typeof window !== 'undefined'
      ? getComputedStyle(document.documentElement).getPropertyValue('--accent-up').trim() || '#34d399'
      : '#34d399'
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-24 w-full rounded-lg bg-ink-950">
      <polyline fill="none" stroke={downStroke} strokeWidth="2" points={toPoints('down')} />
      <polyline fill="none" stroke={upStroke} strokeWidth="2" points={toPoints('up')} />
    </svg>
  )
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
    <section className="min-w-0 rounded-xl border border-ink-700 bg-ink-900/60 p-4">
      <header className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-slate-200">{title}</h2>
        {extra}
      </header>
      <div className="min-w-0">{children}</div>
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

function CoreBadge({ status }: { status: CoreStatus }): React.JSX.Element {
  return (
    <span
      className={`inline-flex min-w-12 justify-center rounded-md border px-2 py-0.5 text-xs ${CORE_STATUS_STYLE[status]}`}
    >
      {CORE_STATUS_TEXT[status]}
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

function LogPanel({
  logs,
  className
}: {
  logs: CoreLogEntry[]
  className: string
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const element = containerRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [logs])

  return (
    <div
      ref={containerRef}
      className={`min-w-0 overflow-x-hidden overflow-y-auto rounded-lg bg-ink-950 px-3 py-2 font-mono text-[12px] ${className}`}
    >
      {logs.length === 0 ? (
        <div className="py-6 text-center text-slate-500">暂无内核日志</div>
      ) : (
        <div className="flex min-w-0 flex-col gap-1.5">
          {logs.map((entry, index) => (
            <div
              key={`${entry.time}-${index}`}
              className="min-w-0 rounded-md px-2 py-1.5 leading-5 odd:bg-ink-900/40"
            >
              <div className="mb-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                <span className="text-slate-500">{formatTime(entry.time)}</span>
                <span className={`font-medium uppercase ${logLevelClass(entry.level)}`}>
                  {entry.level}
                </span>
                <span className="text-slate-600">{entry.source}</span>
              </div>
              <div className="break-all whitespace-pre-wrap text-slate-300">
                {shortenLogText(entry.text)}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default function App(): React.JSX.Element {
  const [active, setActive] = useState('overview')
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [logText, setLogText] = useState('')
  const [selfTest, setSelfTest] = useState<SelfTestResult | null>(null)
  const [testing, setTesting] = useState(false)
  const [coreState, setCoreState] = useState<CoreState | null>(null)
  const [coreLogs, setCoreLogs] = useState<CoreLogEntry[]>([])
  const [coreBusy, setCoreBusy] = useState(false)
  const [profiles, setProfiles] = useState<ProfileSnapshot | null>(null)
  const [subscribeUrl, setSubscribeUrl] = useState('')
  const [profileBusy, setProfileBusy] = useState(false)
  const [profileError, setProfileError] = useState('')
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [proxies, setProxies] = useState<ProxiesSnapshot | null>(null)
  const [selectedGroup, setSelectedGroup] = useState<string>('')
  const [delayMap, setDelayMap] = useState<Record<string, number | null>>({})
  const [proxyBusy, setProxyBusy] = useState(false)
  const [proxyError, setProxyError] = useState('')
  const [sysProxy, setSysProxy] = useState<SystemProxySnapshot | null>(null)
  const [sysProxyBusy, setSysProxyBusy] = useState(false)
  const [sysProxyError, setSysProxyError] = useState('')
  const [traffic, setTraffic] = useState<TrafficSample[]>([])
  const [connections, setConnections] = useState<ConnectionsSnapshot | null>(null)
  const [connBusy, setConnBusy] = useState(false)
  const [connError, setConnError] = useState('')
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [settingsBusy, setSettingsBusy] = useState(false)
  const [settingsError, setSettingsError] = useState('')
  const [settingsHint, setSettingsHint] = useState('')
  const [appUpdate, setAppUpdate] = useState<AppUpdateSnapshot | null>(null)
  const [updateBusy, setUpdateBusy] = useState(false)
  const [updatePromptOpen, setUpdatePromptOpen] = useState(false)
  const [updateActionBusy, setUpdateActionBusy] = useState(false)

  const refreshLog = useCallback(async () => {
    setLogText(await window.hhc.readLogTail(200))
  }, [])

  const refreshProxies = useCallback(async () => {
    try {
      const snapshot = await window.hhc.getProxies()
      setProxies(snapshot)
      setProxyError('')
      setSelectedGroup((prev) => {
        if (prev && snapshot.groups.some((group) => group.name === prev)) return prev
        return snapshot.groups[0]?.name ?? ''
      })
      setDelayMap((prev) => {
        const next = { ...prev }
        for (const node of snapshot.nodes) {
          if (node.delay != null) next[node.name] = node.delay
        }
        return next
      })
    } catch (error) {
      setProxies(null)
      setProxyError((error as Error).message)
    }
  }, [])

  useEffect(() => {
    window.hhc.getAppInfo().then(setInfo)
    window.hhc.getProfileSnapshot().then(setProfiles)
    window.hhc.getSystemProxy().then(setSysProxy)
    window.hhc.getSettings().then((next) => {
      setSettings(next)
      applyTheme(next.theme)
    })
    window.hhc.getAppUpdate().then(setAppUpdate)
    refreshLog()
  }, [refreshLog])

  useEffect(() => {
    if (settings?.theme) applyTheme(settings.theme)
  }, [settings?.theme])

  const appendCoreLog = useCallback((entry: CoreLogEntry) => {
    setCoreLogs((prev) => {
      const next = [...prev, entry]
      return next.length > 500 ? next.slice(-500) : next
    })
  }, [])

  useEffect(() => {
    let alive = true
    window.hhc.getCoreSnapshot().then((snapshot) => {
      if (!alive) return
      setCoreState(snapshot.state)
      setCoreLogs(snapshot.logs)
    })
    const offState = window.hhc.onCoreState((state) => setCoreState(state))
    const offLog = window.hhc.onCoreLog(appendCoreLog)
    const offProfiles = window.hhc.onProfiles((snapshot) => setProfiles(snapshot))
    const offSysProxy = window.hhc.onSystemProxy((snapshot) => setSysProxy(snapshot))
    const offTraffic = window.hhc.onTraffic((sample) => {
      setTraffic((prev) => {
        const next = [...prev, sample]
        return next.length > 60 ? next.slice(-60) : next
      })
    })
    const offUpdate = window.hhc.onAppUpdate((snapshot) => setAppUpdate(snapshot))
    const offPrompt = window.hhc.onAppUpdatePrompt((snapshot) => {
      setAppUpdate(snapshot)
      setUpdatePromptOpen(true)
    })
    return () => {
      alive = false
      offState()
      offLog()
      offProfiles()
      offSysProxy()
      offTraffic()
      offUpdate()
      offPrompt()
    }
  }, [appendCoreLog])

  const toggleSystemProxy = useCallback(async () => {
    setSysProxyBusy(true)
    setSysProxyError('')
    try {
      const next =
        sysProxy?.enabled && sysProxy.managed
          ? await window.hhc.disableSystemProxy()
          : await window.hhc.enableSystemProxy()
      setSysProxy(next)
    } catch (error) {
      setSysProxyError((error as Error).message)
    } finally {
      setSysProxyBusy(false)
    }
  }, [sysProxy])

  useEffect(() => {
    if (coreState?.status === 'running' && (active === 'proxies' || active === 'overview')) {
      void refreshProxies()
    }
  }, [coreState?.status, active, refreshProxies])

  const refreshConnections = useCallback(async () => {
    try {
      setConnections(await window.hhc.getConnections())
      setConnError('')
    } catch (error) {
      setConnections(null)
      setConnError((error as Error).message)
    }
  }, [])

  useEffect(() => {
    if (active !== 'connections' || coreState?.status !== 'running') return
    void refreshConnections()
    const timer = setInterval(() => {
      void refreshConnections()
    }, 1500)
    return () => clearInterval(timer)
  }, [active, coreState?.status, refreshConnections])

  const saveSettings = useCallback(async (patch: AppSettingsPatch) => {
    setSettingsBusy(true)
    setSettingsError('')
    setSettingsHint('')
    try {
      const next = await window.hhc.patchSettings(patch)
      setSettings(next)
      if (next.theme) applyTheme(next.theme)
      setSettingsHint('设置已保存')
    } catch (error) {
      setSettingsError((error as Error).message)
    } finally {
      setSettingsBusy(false)
    }
  }, [])

  const runTest = useCallback(async () => {
    setTesting(true)
    try {
      setSelfTest(await window.hhc.runSelfTest())
      await refreshLog()
    } finally {
      setTesting(false)
    }
  }, [refreshLog])

  const openDir = useCallback(async (target: 'userData' | 'log' | 'licenses') => {
    await window.hhc.openDir(target)
  }, [])

  const runUpdateCheck = useCallback(async () => {
    setUpdateBusy(true)
    setSettingsError('')
    try {
      setAppUpdate(await window.hhc.checkAppUpdate())
    } catch (error) {
      setSettingsError((error as Error).message)
    } finally {
      setUpdateBusy(false)
    }
  }, [])

  const startAppUpdate = useCallback(async () => {
    setUpdatePromptOpen(true)
    setUpdateActionBusy(true)
    setSettingsError('')
    try {
      setAppUpdate(await window.hhc.downloadAppUpdate())
    } catch (error) {
      setSettingsError((error as Error).message)
    } finally {
      setUpdateActionBusy(false)
    }
  }, [])

  const runCoreAction = useCallback(async (action: 'start' | 'stop' | 'restart') => {
    setCoreBusy(true)
    try {
      const next =
        action === 'start'
          ? await window.hhc.startCore()
          : action === 'stop'
            ? await window.hhc.stopCore()
            : await window.hhc.restartCore()
      setCoreState(next)
      if (next.status === 'running') await refreshProxies()
    } finally {
      setCoreBusy(false)
    }
  }, [refreshProxies])

  const withProfileBusy = useCallback(async (action: () => Promise<void>) => {
    setProfileBusy(true)
    setProfileError('')
    try {
      await action()
      setProfiles(await window.hhc.getProfileSnapshot())
      if ((await window.hhc.getCoreSnapshot()).state.status === 'running') {
        await refreshProxies()
      }
    } catch (error) {
      setProfileError((error as Error).message)
    } finally {
      setProfileBusy(false)
    }
  }, [refreshProxies])

  const activeProfile = useMemo(() => {
    if (!profiles?.activeId) return null
    return profiles.profiles.find((item) => item.id === profiles.activeId) ?? null
  }, [profiles])

  const currentGroup = useMemo(() => {
    if (!proxies) return null
    return proxies.groups.find((group) => group.name === selectedGroup) ?? proxies.groups[0] ?? null
  }, [proxies, selectedGroup])

  const current = NAV.find((item) => item.key === active)
  const coreStatus = coreState?.status ?? 'stopped'
  const coreActive = coreStatus === 'starting' || coreStatus === 'running' || coreStatus === 'stopping'
  const coreRunning = coreStatus === 'running'

  const updatePhase = appUpdate?.phase ?? 'idle'
  const updateLocked = updatePhase === 'downloading' || updatePhase === 'installing' || updateActionBusy

  return (
    <div className="flex h-full">
      {updatePromptOpen && appUpdate?.hasUpdate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <div className="w-full max-w-md rounded-xl border border-ink-700 bg-ink-900 p-5 shadow-xl">
            <div className="text-sm font-medium text-slate-100">发现新版本 {appUpdate.latest}</div>
            <div className="mt-2 text-xs text-slate-400">
              当前版本 {appUpdate.current}，点击下载后会自动安装并重启。
              {appUpdate.updateKind === 'patch'
                ? ` 这是小版本更新${appUpdate.downloadSize > 0 ? `，约 ${formatBytes(appUpdate.downloadSize)}` : ''}。`
                : ' 这是完整更新，需要下载安装包。'}
            </div>
            {appUpdate.notes && (
              <div className="mt-3 max-h-32 overflow-x-hidden overflow-y-auto rounded-lg bg-ink-950 p-3 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-slate-400">
                {appUpdate.notes}
              </div>
            )}
            {(updatePhase === 'downloading' || updatePhase === 'installing') && (
              <div className="mt-4">
                <div className="mb-1 flex items-center justify-between text-xs text-slate-400">
                  <span>{updatePhase === 'installing' ? '正在安装并重启…' : '正在下载新版本…'}</span>
                  <span className="font-mono">
                    {updatePhase === 'installing'
                      ? '100%'
                      : appUpdate.total > 0
                        ? `${appUpdate.percent}%`
                        : formatBytes(appUpdate.received)}
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-ink-950">
                  <div
                    className="h-full rounded-full bg-sky-400 transition-[width]"
                    style={{
                      width: `${updatePhase === 'installing' ? 100 : appUpdate.total > 0 ? appUpdate.percent : 8}%`
                    }}
                  />
                </div>
                {updatePhase === 'downloading' && (
                  <div className="mt-1 text-[11px] text-slate-500">
                    {formatBytes(appUpdate.received)}
                    {appUpdate.total > 0 ? ` / ${formatBytes(appUpdate.total)}` : ''}
                  </div>
                )}
              </div>
            )}
            {appUpdate.error && updatePhase === 'error' && (
              <div className="mt-3 text-xs text-rose-300">{appUpdate.error}</div>
            )}
            <div className="mt-4 flex justify-end gap-2">
              {!updateLocked && (
                <Button onClick={() => setUpdatePromptOpen(false)}>稍后</Button>
              )}
              {updatePhase !== 'downloading' && updatePhase !== 'installing' && (
                <Button disabled={updateLocked} onClick={() => void startAppUpdate()}>
                  {updatePhase === 'error' ? '重试下载' : '下载'}
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
      <aside className="flex w-52 shrink-0 flex-col border-r border-ink-800 bg-ink-900/80">
        <div className="px-4 py-4">
          <div className="text-sm font-semibold tracking-wide text-slate-100">HHC Clash</div>
        </div>
        <nav className="flex flex-col gap-1 px-2">
          {NAV.map((item) => {
            const isActive = item.key === active
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActive(item.key)}
                className={`rounded-lg px-3 py-2 text-left text-sm transition ${
                  isActive
                    ? 'bg-sky-500/15 text-sky-200'
                    : 'text-slate-400 hover:bg-ink-800 hover:text-slate-200'
                }`}
              >
                {item.label}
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

      <main className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto p-5">
        <div className="mb-4">
          <h1 className="text-base font-semibold text-slate-100">{current?.label}</h1>
        </div>

        {active === 'logs' ? (
          <Card
            title="实时内核日志"
            extra={<span className="text-xs text-slate-500">保留最近 500 条</span>}
          >
            <LogPanel logs={coreLogs} className="h-[min(70vh,560px)]" />
          </Card>
        ) : active === 'profiles' ? (
          <div className="flex flex-col gap-4">
            <Card
              title="导入配置"
              extra={
                <div className="flex gap-2">
                  <Button
                    disabled={profileBusy}
                    onClick={() =>
                      withProfileBusy(async () => {
                        await window.hhc.importProfileFile()
                      })
                    }
                  >
                    导入本地 YAML
                  </Button>
                </div>
              }
            >
              <div className="flex flex-col gap-2">
                <div className="flex gap-2">
                  <input
                    value={subscribeUrl}
                    onChange={(event) => setSubscribeUrl(event.target.value)}
                    placeholder="订阅 URL（http/https）"
                    className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-sky-500/50"
                  />
                  <Button
                    disabled={profileBusy || !subscribeUrl.trim()}
                    onClick={() =>
                      withProfileBusy(async () => {
                        await window.hhc.importProfileUrl(subscribeUrl.trim())
                        setSubscribeUrl('')
                      })
                    }
                  >
                    导入订阅
                  </Button>
                </div>
                <div className="text-xs text-slate-500">
                  远程无外网时用包内 `samples/direct-demo.yaml`，或点「导入本地 YAML」。开启系统代理后浏览器可直接出网。
                </div>
                {profileError && <div className="text-xs text-rose-300">{profileError}</div>}
              </div>
            </Card>

            <Card title="配置列表">
              {!profiles || profiles.profiles.length === 0 ? (
                <div className="text-xs text-slate-500">暂无配置</div>
              ) : (
                <div className="flex flex-col gap-2">
                  {profiles.profiles.map((profile) => {
                    const isActive = profiles.activeId === profile.id
                    return (
                      <div
                        key={profile.id}
                        className={`rounded-lg border px-3 py-2 ${
                          isActive
                            ? 'border-sky-500/40 bg-sky-500/10'
                            : 'border-ink-700 bg-ink-950/40'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            {renamingId === profile.id ? (
                              <div className="flex flex-wrap items-center gap-2">
                                <input
                                  value={renameDraft}
                                  onChange={(event) => setRenameDraft(event.target.value)}
                                  maxLength={80}
                                  className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-sky-500/50"
                                  autoFocus
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                      event.preventDefault()
                                      void withProfileBusy(async () => {
                                        await window.hhc.renameProfile(profile.id, renameDraft)
                                        setRenamingId(null)
                                        setRenameDraft('')
                                      })
                                    }
                                    if (event.key === 'Escape') {
                                      setRenamingId(null)
                                      setRenameDraft('')
                                    }
                                  }}
                                />
                                <Button
                                  disabled={profileBusy || !renameDraft.trim()}
                                  onClick={() =>
                                    withProfileBusy(async () => {
                                      await window.hhc.renameProfile(profile.id, renameDraft)
                                      setRenamingId(null)
                                      setRenameDraft('')
                                    })
                                  }
                                >
                                  保存
                                </Button>
                                <Button
                                  disabled={profileBusy}
                                  onClick={() => {
                                    setRenamingId(null)
                                    setRenameDraft('')
                                  }}
                                >
                                  取消
                                </Button>
                              </div>
                            ) : (
                              <div className="text-sm text-slate-100">{profile.name}</div>
                            )}
                            <div className="mt-1 text-[11px] text-slate-500">
                              {SOURCE_TEXT[profile.source]}
                              {profile.url ? ` · ${profile.url}` : ''}
                            </div>
                            <div className="mt-1 font-mono text-[11px] text-slate-600">
                              更新于 {profile.updatedAt}
                            </div>
                          </div>
                          <div className="flex shrink-0 flex-wrap justify-end gap-2">
                            {renamingId !== profile.id && (
                              <Button
                                disabled={profileBusy}
                                onClick={() => {
                                  setRenamingId(profile.id)
                                  setRenameDraft(profile.name)
                                }}
                              >
                                重命名
                              </Button>
                            )}
                            <Button
                              disabled={profileBusy || isActive}
                              onClick={() =>
                                withProfileBusy(async () => {
                                  await window.hhc.activateProfile(profile.id)
                                })
                              }
                            >
                              {isActive ? '使用中' : '启用'}
                            </Button>
                            {profile.source === 'url' && (
                              <Button
                                disabled={profileBusy}
                                onClick={() =>
                                  withProfileBusy(async () => {
                                    await window.hhc.updateProfile(profile.id)
                                  })
                                }
                              >
                                更新
                              </Button>
                            )}
                            {profile.source !== 'builtin' && (
                              <Button
                                disabled={profileBusy}
                                onClick={() =>
                                  withProfileBusy(async () => {
                                    await window.hhc.deleteProfile(profile.id)
                                  })
                                }
                              >
                                删除
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </Card>
          </div>
        ) : active === 'proxies' ? (
          <div className="flex flex-col gap-4">
            <Card
              title="代理模式"
              extra={
                <div className="flex gap-2">
                  {MODE_OPTIONS.map((option) => (
                    <Button
                      key={option.value}
                      disabled={proxyBusy}
                      onClick={async () => {
                        setProxyBusy(true)
                        setProxyError('')
                        try {
                          setProxies(await window.hhc.setMode(option.value))
                          setProfiles(await window.hhc.getProfileSnapshot())
                        } catch (error) {
                          setProxyError((error as Error).message)
                        } finally {
                          setProxyBusy(false)
                        }
                      }}
                    >
                      {(proxies?.mode ?? profiles?.mode) === option.value
                        ? `✓ ${option.label}`
                        : option.label}
                    </Button>
                  ))}
                  <Button disabled={proxyBusy || !coreRunning} onClick={() => refreshProxies()}>
                    刷新
                  </Button>
                </div>
              }
            >
              <div className="text-xs text-slate-500">
                当前模式：{proxies?.mode ?? profiles?.mode ?? 'rule'}。全局模式下流量走策略组所选节点；规则模式按配置规则分流。
              </div>
              {proxyError && <div className="mt-2 text-xs text-rose-300">{proxyError}</div>}
              {!coreRunning && (
                <div className="mt-2 text-xs text-amber-300">内核未运行，先到概览页启动内核。</div>
              )}
            </Card>

            <div className="grid grid-cols-[220px_1fr] gap-4">
              <Card title="策略组">
                {!proxies || proxies.groups.length === 0 ? (
                  <div className="text-xs text-slate-500">暂无策略组</div>
                ) : (
                  <div className="flex flex-col gap-1">
                    {proxies.groups.map((group) => (
                      <button
                        key={group.name}
                        type="button"
                        onClick={() => setSelectedGroup(group.name)}
                        className={`rounded-lg px-3 py-2 text-left text-xs transition ${
                          currentGroup?.name === group.name
                            ? 'bg-sky-500/15 text-sky-200'
                            : 'text-slate-400 hover:bg-ink-800'
                        }`}
                      >
                        <div className="font-medium">{group.name}</div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {group.type}
                          {group.now ? ` · ${group.now}` : ''}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </Card>

              <Card
                title={currentGroup ? `节点 · ${currentGroup.name}` : '节点'}
                extra={
                  currentGroup ? (
                    <Button
                      disabled={proxyBusy || !coreRunning}
                      onClick={async () => {
                        setProxyBusy(true)
                        setProxyError('')
                        try {
                          const results = await window.hhc.testDelay(currentGroup.all)
                          setDelayMap((prev) => {
                            const next = { ...prev }
                            for (const item of results) next[item.name] = item.delay
                            return next
                          })
                        } catch (error) {
                          setProxyError((error as Error).message)
                        } finally {
                          setProxyBusy(false)
                        }
                      }}
                    >
                      测延迟
                    </Button>
                  ) : undefined
                }
              >
                {!currentGroup ? (
                  <div className="text-xs text-slate-500">选择左侧策略组</div>
                ) : (
                  <div className="flex flex-col gap-1">
                    {currentGroup.all.map((name) => {
                      const selected = currentGroup.now === name
                      const delayValue = delayMap[name]
                      return (
                        <button
                          key={name}
                          type="button"
                          disabled={!currentGroup.selectable || proxyBusy || !coreRunning}
                          onClick={async () => {
                            if (!currentGroup.selectable) return
                            setProxyBusy(true)
                            setProxyError('')
                            try {
                              setProxies(await window.hhc.selectProxy(currentGroup.name, name))
                            } catch (error) {
                              setProxyError((error as Error).message)
                            } finally {
                              setProxyBusy(false)
                            }
                          }}
                          className={`flex items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition ${
                            selected
                              ? 'border border-sky-500/40 bg-sky-500/10 text-sky-100'
                              : 'border border-transparent text-slate-300 hover:bg-ink-800'
                          } disabled:cursor-not-allowed disabled:opacity-60`}
                        >
                          <span>{name}</span>
                          <span className={`font-mono text-[11px] ${delayColorClass(delayValue)}`}>
                            {formatDelay(delayValue)}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </Card>
            </div>
          </div>
        ) : active === 'connections' ? (
          <div className="flex flex-col gap-4">
            <Card
              title="活动连接"
              extra={
                <div className="flex gap-2">
                  <Button onClick={() => void refreshConnections()} disabled={connBusy || !coreRunning}>
                    刷新
                  </Button>
                  <Button
                    disabled={connBusy || !coreRunning}
                    onClick={() => {
                      setConnBusy(true)
                      void window.hhc
                        .closeAllConnections()
                        .then(setConnections)
                        .catch((error) => setConnError((error as Error).message))
                        .finally(() => setConnBusy(false))
                    }}
                  >
                    关闭全部
                  </Button>
                </div>
              }
            >
              {!coreRunning ? (
                <div className="text-xs text-slate-500">内核未运行</div>
              ) : (
                <>
                  <div className="mb-3 grid grid-cols-2 gap-x-6">
                    <PathRow label="累计上传" value={formatBytes(connections?.uploadTotal ?? 0)} />
                    <PathRow label="累计下载" value={formatBytes(connections?.downloadTotal ?? 0)} />
                  </div>
                  {connError && <div className="mb-2 text-xs text-rose-300">{connError}</div>}
                  {!connections || connections.connections.length === 0 ? (
                    <div className="text-xs text-slate-500">暂无活动连接</div>
                  ) : (
                    <div className="max-h-[520px] overflow-auto">
                      <table className="w-full text-left text-xs text-slate-300">
                        <thead className="sticky top-0 bg-ink-900 text-slate-500">
                          <tr>
                            <th className="px-2 py-1.5 font-medium">主机</th>
                            <th className="px-2 py-1.5 font-medium">规则</th>
                            <th className="px-2 py-1.5 font-medium">链路</th>
                            <th className="px-2 py-1.5 font-medium">上传</th>
                            <th className="px-2 py-1.5 font-medium">下载</th>
                            <th className="px-2 py-1.5 font-medium"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {connections.connections.map((item) => (
                            <tr key={item.id} className="border-t border-ink-800">
                              <td className="max-w-[180px] truncate px-2 py-1.5" title={item.host}>
                                {item.host}
                              </td>
                              <td className="max-w-[140px] truncate px-2 py-1.5" title={item.rule}>
                                {item.rule}
                              </td>
                              <td className="max-w-[140px] truncate px-2 py-1.5" title={item.chains.join(' → ')}>
                                {item.chains.join(' → ') || '—'}
                              </td>
                              <td className="px-2 py-1.5 font-mono">{formatBytes(item.upload)}</td>
                              <td className="px-2 py-1.5 font-mono">{formatBytes(item.download)}</td>
                              <td className="px-2 py-1.5">
                                <Button
                                  disabled={connBusy}
                                  onClick={() => {
                                    setConnBusy(true)
                                    void window.hhc
                                      .closeConnection(item.id)
                                      .then(setConnections)
                                      .catch((error) => setConnError((error as Error).message))
                                      .finally(() => setConnBusy(false))
                                  }}
                                >
                                  关闭
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </Card>
          </div>
        ) : active === 'settings' ? (
          <div className="flex flex-col gap-4">
            <Card title="主题">
              <div className="flex flex-wrap gap-2">
                {THEME_OPTIONS.map((option) => {
                  const selected = (settings?.theme ?? 'dark') === option.value
                  return (
                    <button
                      key={option.value}
                      type="button"
                      disabled={settingsBusy || !settings}
                      onClick={() => void saveSettings({ theme: option.value })}
                      className={`min-w-24 rounded-md border px-3 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-50 ${
                        selected
                          ? 'border-sky-500/50 bg-sky-500/15 text-slate-100'
                          : 'border-ink-700 bg-ink-950 text-slate-300 hover:bg-ink-800'
                      }`}
                    >
                      <div className="text-xs font-medium">{option.label}</div>
                      <div className="mt-0.5 text-[11px] text-slate-500">{option.hint}</div>
                    </button>
                  )
                })}
              </div>
            </Card>

            <Card title="端口">
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs text-slate-400">
                  混合端口
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={settings?.mixedPort ?? 7890}
                    onChange={(event) =>
                      setSettings((prev) =>
                        prev ? { ...prev, mixedPort: Number(event.target.value) } : prev
                      )
                    }
                    className="mt-1 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-1.5 font-mono text-xs text-slate-200"
                  />
                </label>
                <label className="text-xs text-slate-400">
                  控制端口
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={settings?.controllerPort ?? 9090}
                    onChange={(event) =>
                      setSettings((prev) =>
                        prev ? { ...prev, controllerPort: Number(event.target.value) } : prev
                      )
                    }
                    className="mt-1 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-1.5 font-mono text-xs text-slate-200"
                  />
                </label>
              </div>
              <div className="mt-3">
                <Button
                  disabled={settingsBusy || !settings}
                  onClick={() =>
                    void saveSettings({
                      mixedPort: settings?.mixedPort,
                      controllerPort: settings?.controllerPort
                    })
                  }
                >
                  保存并在需要时重启内核
                </Button>
              </div>
            </Card>

            <Card title="启动">
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={Boolean(settings?.autoStart)}
                  onChange={(event) => void saveSettings({ autoStart: event.target.checked })}
                />
                开机自启
              </label>
              <label className="mt-2 flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={Boolean(settings?.autoEnableProxy)}
                  onChange={(event) => void saveSettings({ autoEnableProxy: event.target.checked })}
                />
                启动后自动开启系统代理
              </label>
            </Card>

            <Card title="订阅自动更新">
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={Boolean(settings?.autoUpdateProfiles)}
                  onChange={(event) => void saveSettings({ autoUpdateProfiles: event.target.checked })}
                />
                按间隔自动更新订阅配置
              </label>
              <label className="mt-3 block text-xs text-slate-400">
                间隔（小时）
                <input
                  type="number"
                  min={1}
                  max={168}
                  value={settings?.autoUpdateIntervalHours ?? 24}
                  onChange={(event) =>
                    setSettings((prev) =>
                      prev
                        ? { ...prev, autoUpdateIntervalHours: Number(event.target.value) }
                        : prev
                    )
                  }
                  className="mt-1 w-32 rounded-md border border-ink-700 bg-ink-950 px-3 py-1.5 font-mono text-xs text-slate-200"
                />
              </label>
              <div className="mt-3">
                <Button
                  disabled={settingsBusy || !settings}
                  onClick={() =>
                    void saveSettings({ autoUpdateIntervalHours: settings?.autoUpdateIntervalHours })
                  }
                >
                  保存间隔
                </Button>
              </div>
            </Card>

            <Card title="TUN 模式">
              <label className="flex items-center gap-2 text-sm text-slate-500">
                <input type="checkbox" disabled checked={false} />
                启用 TUN（需管理员服务，v0.2 提供）
              </label>
              <div className="mt-2 text-xs text-slate-500">
                当前仅系统代理。商店应用和部分游戏不读系统代理，后续 TUN 再覆盖。
              </div>
            </Card>

            <Card title="应用更新">
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={Boolean(settings?.autoCheckAppUpdate)}
                  onChange={(event) => void saveSettings({ autoCheckAppUpdate: event.target.checked })}
                />
                启动后自动检查新版本，发现新版本时弹出提示
              </label>
              <label className="mt-3 block text-xs text-slate-400">
                更新源（留空则用 GitHub Releases）
                <input
                  value={settings?.updateFeedUrl ?? ''}
                  onChange={(event) =>
                    setSettings((prev) => (prev ? { ...prev, updateFeedUrl: event.target.value } : prev))
                  }
                  placeholder="https://api.github.com/repos/huhongchang-star/hhc-clash/releases/latest"
                  className="mt-1 w-full rounded-md border border-ink-700 bg-ink-950 px-3 py-1.5 font-mono text-xs text-slate-200"
                />
              </label>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  disabled={settingsBusy || !settings}
                  onClick={() => void saveSettings({ updateFeedUrl: settings?.updateFeedUrl ?? '' })}
                >
                  保存更新源
                </Button>
                <Button disabled={updateBusy} onClick={() => void runUpdateCheck()}>
                  {updateBusy ? '检查中…' : '检查更新'}
                </Button>
                {appUpdate?.hasUpdate && (
                  <Button
                    disabled={updateLocked}
                    onClick={() => {
                      setUpdatePromptOpen(true)
                      void startAppUpdate()
                    }}
                  >
                    {updateLocked ? '更新中…' : '下载并安装'}
                  </Button>
                )}
                {appUpdate?.downloadUrl && (
                  <Button onClick={() => void window.hhc.openExternal('https://github.com/huhongchang-star/hhc-clash/releases')}>
                    打开发布页
                  </Button>
                )}
              </div>
              <div className="mt-3 text-xs text-slate-400">
                当前 {appUpdate?.current ?? info?.version ?? '—'}
                {appUpdate?.latest ? ` · 远端 ${appUpdate.latest}` : ''}
                {appUpdate?.hasUpdate
                  ? ` · 有新版本${appUpdate.updateKind === 'patch' ? ' · 小版本' : appUpdate.updateKind === 'full' ? ' · 完整包' : ''}`
                  : appUpdate?.checkedAt && !appUpdate.error
                    ? ' · 已是最新或暂无更高版本'
                    : ''}
              </div>
              {(updatePhase === 'downloading' || updatePhase === 'installing') && (
                <div className="mt-3">
                  <div className="mb-1 flex items-center justify-between text-xs text-slate-400">
                    <span>{updatePhase === 'installing' ? '正在安装并重启…' : '正在下载新版本…'}</span>
                    <span className="font-mono">
                      {updatePhase === 'installing'
                        ? '100%'
                        : appUpdate && appUpdate.total > 0
                          ? `${appUpdate.percent}%`
                          : formatBytes(appUpdate?.received ?? 0)}
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-ink-950">
                    <div
                      className="h-full rounded-full bg-sky-400 transition-[width]"
                      style={{
                        width: `${
                          updatePhase === 'installing'
                            ? 100
                            : appUpdate && appUpdate.total > 0
                              ? appUpdate.percent
                              : 8
                        }%`
                      }}
                    />
                  </div>
                </div>
              )}
              {appUpdate?.error && <div className="mt-1 text-xs text-amber-300">{appUpdate.error}</div>}
              {appUpdate?.notes && (
                <div className="mt-2 max-h-32 overflow-x-hidden overflow-y-auto rounded-lg bg-ink-950 p-3 font-mono text-[11px] leading-relaxed break-words whitespace-pre-wrap text-slate-400">
                  {appUpdate.notes}
                </div>
              )}
            </Card>

            <Card
              title="许可证与源码"
              extra={<Button onClick={() => openDir('licenses')}>打开许可证目录</Button>}
            >
              <div className="text-xs leading-relaxed text-slate-400">
                本程序 MIT。内核 mihomo 为 GPL-3.0，以独立进程分发。
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button onClick={() => void window.hhc.openExternal('https://github.com/huhongchang-star/hhc-clash')}>
                  本程序源码
                </Button>
                <Button onClick={() => void window.hhc.openExternal('https://github.com/MetaCubeX/mihomo')}>
                  mihomo 源码
                </Button>
              </div>
            </Card>

            <Card title="日志">
              <label className="block text-xs text-slate-400">
                保留天数
                <input
                  type="number"
                  min={1}
                  max={90}
                  value={settings?.logKeepDays ?? 7}
                  onChange={(event) =>
                    setSettings((prev) =>
                      prev ? { ...prev, logKeepDays: Number(event.target.value) } : prev
                    )
                  }
                  className="mt-1 w-32 rounded-md border border-ink-700 bg-ink-950 px-3 py-1.5 font-mono text-xs text-slate-200"
                />
              </label>
              <div className="mt-3 flex gap-2">
                <Button
                  disabled={settingsBusy || !settings}
                  onClick={() => void saveSettings({ logKeepDays: settings?.logKeepDays })}
                >
                  保存并清理过期日志
                </Button>
                <Button
                  disabled={settingsBusy}
                  onClick={() => {
                    setSettingsBusy(true)
                    void window.hhc
                      .cleanupLogs()
                      .then((count) => setSettingsHint(`已清理 ${count} 个过期日志`))
                      .catch((error) => setSettingsError((error as Error).message))
                      .finally(() => setSettingsBusy(false))
                  }}
                >
                  立即清理
                </Button>
              </div>
            </Card>
            {settingsError && <div className="text-xs text-rose-300">{settingsError}</div>}
            {settingsHint && <div className="text-xs text-emerald-300">{settingsHint}</div>}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-4">
              <Card title="内核" extra={<CoreBadge status={coreStatus} />}>
                {coreState?.status === 'running' ? (
                  <div className="grid grid-cols-2 gap-x-6">
                    <PathRow label="版本" value={coreState.version ?? '—'} />
                    <PathRow label="进程 PID" value={coreState.pid ? String(coreState.pid) : '—'} />
                    <PathRow
                      label="混合代理"
                      value={coreState.mixedPort ? `127.0.0.1:${coreState.mixedPort}` : '—'}
                    />
                    <PathRow
                      label="控制端口"
                      value={
                        coreState.controllerPort ? `127.0.0.1:${coreState.controllerPort}` : '—'
                      }
                    />
                  </div>
                ) : (
                  <div>
                    <div className="text-sm text-slate-400">
                      {CORE_STATUS_HINT[coreStatus] ?? '内核未运行'}
                    </div>
                    {coreState?.error && (
                      <div className="mt-1 break-all text-xs text-rose-300">{coreState.error}</div>
                    )}
                  </div>
                )}
                {coreState && coreState.restarts > 0 && (
                  <div className="mt-2 text-xs text-amber-300">
                    自动重启计数：{coreState.restarts}/3
                  </div>
                )}
                <div className="mt-3 flex gap-2">
                  <Button
                    onClick={() => runCoreAction('start')}
                    disabled={coreBusy || coreActive || !coreState}
                  >
                    启动
                  </Button>
                  <Button
                    onClick={() => runCoreAction('stop')}
                    disabled={
                      coreBusy ||
                      !coreState ||
                      (coreStatus !== 'running' &&
                        coreStatus !== 'starting' &&
                        coreStatus !== 'crashed')
                    }
                  >
                    停止
                  </Button>
                  <Button
                    onClick={() => runCoreAction('restart')}
                    disabled={
                      coreBusy ||
                      !coreState ||
                      coreStatus === 'starting' ||
                      coreStatus === 'stopping'
                    }
                  >
                    重启
                  </Button>
                </div>
                {coreState?.binaryPath && (
                  <PathRow label="内核文件" value={coreState.binaryPath} />
                )}
              </Card>
              <Card
                title="系统代理"
                extra={
                  <span
                    className={`inline-flex rounded-md border px-2 py-0.5 text-xs ${
                      sysProxy?.enabled
                        ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                        : 'border-slate-500/30 bg-slate-500/15 text-slate-300'
                    }`}
                  >
                    {!sysProxy
                      ? '…'
                      : !sysProxy.supported
                        ? '不支持'
                        : sysProxy.enabled
                          ? '已开启'
                          : '已关闭'}
                  </span>
                }
              >
                {!sysProxy?.supported ? (
                  <div className="text-sm text-slate-400">仅 Windows 支持系统代理</div>
                ) : (
                  <>
                    <PathRow
                      label="当前值"
                      value={
                        sysProxy.enabled
                          ? sysProxy.server || '已启用'
                          : '系统代理关闭'
                      }
                    />
                    <PathRow
                      label="指向"
                      value={
                        coreState?.mixedPort
                          ? `127.0.0.1:${coreState.mixedPort}`
                          : '内核未运行'
                      }
                    />
                    {sysProxy.managed && (
                      <div className="mt-1 text-xs text-slate-500">由本应用管理，退出时自动还原</div>
                    )}
                    {sysProxyError && (
                      <div className="mt-1 break-all text-xs text-rose-300">{sysProxyError}</div>
                    )}
                    <div className="mt-3 flex gap-2">
                      <Button
                        onClick={() => void toggleSystemProxy()}
                        disabled={
                          sysProxyBusy ||
                          (!sysProxy.enabled &&
                            (coreState?.status !== 'running' || !coreState.mixedPort))
                        }
                      >
                        {sysProxy.enabled && sysProxy.managed ? '关闭系统代理' : '开启系统代理'}
                      </Button>
                    </div>
                  </>
                )}
              </Card>
            </div>

            <Card title="实时速率">
              <div className="mb-2 flex gap-6 text-sm">
                <div>
                  <span className="text-slate-500">下载 </span>
                  <span className="font-mono text-sky-300">
                    {formatRate(traffic[traffic.length - 1]?.down ?? 0)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500">上传 </span>
                  <span className="font-mono text-emerald-300">
                    {formatRate(traffic[traffic.length - 1]?.up ?? 0)}
                  </span>
                </div>
              </div>
              <TrafficChart key={settings?.theme ?? 'dark'} samples={traffic} />
              <div className="mt-1 text-[11px] text-slate-600">下载 / 上传曲线，保留最近 60 秒</div>
            </Card>

            <Card
              title="当前配置"
              extra={<Button onClick={() => setActive('profiles')}>管理配置</Button>}
            >
              {activeProfile ? (
                <div className="grid grid-cols-2 gap-x-6">
                  <PathRow label="名称" value={activeProfile.name} />
                  <PathRow label="来源" value={SOURCE_TEXT[activeProfile.source]} />
                  <PathRow label="模式" value={profiles?.mode ?? 'rule'} />
                  <PathRow
                    label="策略组"
                    value={
                      proxies ? `${proxies.groups.length} 组 / ${proxies.nodes.length} 节点` : '—'
                    }
                  />
                </div>
              ) : (
                <div className="text-xs text-slate-500">尚未启用配置，内核使用最小直连规则。</div>
              )}
            </Card>

            <Card
              title="实时内核日志"
              extra={
                <div className="flex items-center gap-3">
                  <span className="text-xs text-slate-500">保留最近 500 条</span>
                  <Button onClick={() => setActive('logs')}>查看全部</Button>
                </div>
              }
            >
              <LogPanel logs={coreLogs.slice(-80)} className="h-44" />
            </Card>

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
                  检查数据目录、日志目录、端口占用、内核、示例配置、许可证与版本比较。启动参数加
                  --selftest 可无界面自检。
                </div>
              )}
            </Card>

            <Card title="应用日志" extra={<Button onClick={refreshLog}>刷新</Button>}>
              <pre className="max-h-64 min-w-0 overflow-x-hidden overflow-y-auto rounded-lg bg-ink-950 p-3 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-slate-400">
                {logText || '暂无日志'}
              </pre>
            </Card>
          </div>
        )}
      </main>
    </div>
  )
}
