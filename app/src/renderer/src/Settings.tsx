import { useConnection } from './teams/StartChat'
import { t } from './locale'
import { useCallback, useEffect, useState } from 'react'
import type {
  Agent,
  AgentId,
  AgentStatus,
  CodexHostCapabilities,
  ThemePreference,
} from '../../shared/protocol'

interface Props {
  language?: 'en' | 'zh-CN'
  onLanguageChange?: (language: 'en' | 'zh-CN') => void
  agents: Agent[]
  enabled: Record<AgentId, boolean>
  defaultProvider: AgentId
  statusByAgent?: Partial<Record<AgentId, AgentStatus | null>>
  scanning: boolean
  providerChangesLocked: boolean
  theme: ThemePreference
  predictions: boolean
  onPredictionsChange: (enabled: boolean) => void
  onEnabledChange: (id: AgentId, enabled: boolean) => void
  onDefaultChange: (id: AgentId) => void
  onRescan: () => void
  onOpenSetup: (id: AgentId) => void
  onThemeChange: (theme: ThemePreference) => void
  projectPath: string | null
}

function providerDescription(agent: Agent) {
  if (agent.id === 'codex' && agent.available) return t(
    'Connect your ChatGPT account to send messages and run assignments.',
    '连接 ChatGPT 账号后即可发送消息和交办工作。',
  )
  if (!agent.available) return agent.hint || t(`Install ${agent.name} and sign in to continue.`, `请先安装并登录 ${agent.name}。`)
  return t(`Bots can use your local ${agent.name} sign-in and tools.`, `Bot 可使用本机的 ${agent.name} 登录和工具。`)
}

function providerStatus(agent: Agent, enabled: boolean, status: AgentStatus | null | undefined) {
  if (!agent.available) return t('Unavailable', '不可用')
  if (!enabled) return t('Off', '已关闭')
  if (status?.state === 'starting') return t('Starting…', '启动中…')
  if (status?.state === 'exited') return t('Check setup', '需检查')
  if (status?.state === 'ready') return t('Available', '可用')
  return t('Available', '可用')
}

// Apply on a clean restart so active work and unsent drafts are never interrupted.
function LanguageSetting({ language: choice, onLanguageChange }: Required<Pick<Props, 'language' | 'onLanguageChange'>>) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function change(next: typeof choice) {
    setBusy(true)
    try {
      await window.openyak.saveLanguage(next)
      onLanguageChange(next)
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="settings-row">
      <div className="settings-copy">
        <strong>{t('Language', '语言')}</strong>
        {choice !== window.openyak.language && <span role="status">{t('Quit and reopen OpenYak to apply.', '退出并重新打开 OpenYak 后生效。')}</span>}
        {failed && <span role="alert">{t('Could not save the language.', '语言设置保存失败。')}</span>}
      </div>
      <div className="settings-segmented" role="group" aria-label={t('Language', '语言')}>
        {(['en', 'zh-CN'] as const).map(lang => (
          <button key={lang} type="button" lang={lang} disabled={busy}
            aria-pressed={choice === lang} className={choice === lang ? 'selected' : ''}
            onClick={() => void change(lang)}>
            {lang === 'en' ? 'English' : '简体中文'}
          </button>
        ))}
      </div>
    </div>
  )
}

export function Settings({
  language,
  onLanguageChange,
  agents,
  enabled,
  defaultProvider,
  statusByAgent = {},
  scanning,
  providerChangesLocked,
  theme,
  predictions,
  onPredictionsChange,
  onEnabledChange,
  onDefaultChange,
  onRescan,
  onOpenSetup,
  onThemeChange,
  projectPath,
}: Props) {
  const connection = useConnection(scanning)
  const { connected } = connection
  const defaultChoices = agents.filter((agent) => agent.available && enabled[agent.id])
  const [capabilities, setCapabilities] = useState<CodexHostCapabilities | null>(null)
  const [capabilityError, setCapabilityError] = useState<string | null>(null)
  const [loadingCapabilities, setLoadingCapabilities] = useState(false)
  const [changingCapability, setChangingCapability] = useState<string | null>(null)

  const refreshCapabilities = useCallback(async () => {
    setLoadingCapabilities(true)
    setCapabilityError(null)
    try {
      setCapabilities(await window.openyak.codexCapabilities(projectPath))
    } catch (error) {
      setCapabilityError(error instanceof Error ? error.message : String(error))
    } finally {
      setLoadingCapabilities(false)
    }
  }, [projectPath])

  useEffect(() => {
    if (!agents.some((agent) => agent.id === 'codex' && agent.available)) return
    const timer = window.setTimeout(() => void refreshCapabilities(), 0)
    return () => window.clearTimeout(timer)
  }, [agents, refreshCapabilities])

  const mutate = async (key: string, action: () => Promise<unknown>) => {
    setChangingCapability(key)
    setCapabilityError(null)
    try {
      await action()
      await refreshCapabilities()
    } catch (error) {
      setCapabilityError(error instanceof Error ? error.message : String(error))
    } finally {
      setChangingCapability(null)
    }
  }

  return (
    <div className="settings-page">
      <div className="settings-content">
        <section className="settings-section" aria-labelledby="settings-appearance-heading">
          <h2 id="settings-appearance-heading">{t('Appearance', '外观')}</h2>
          <div className="settings-card">
            {language && onLanguageChange && <LanguageSetting language={language} onLanguageChange={onLanguageChange} />}
            <div className="settings-row">
              <div className="settings-copy">
                <strong>{t('Theme', '主题')}</strong>
              </div>
              <div className="settings-segmented" aria-label={t('Theme', '主题')}>
                {(['system', 'light', 'dark'] as const).map((choice) => (
                  <button
                    key={choice}
                    type="button"
                    className={theme === choice ? 'selected' : ''}
                    data-tooltip-ignore="true"
                    aria-pressed={theme === choice}
                    onClick={() => onThemeChange(choice)}
                  >
                    {{ system: t('System', '跟随系统'), light: t('Light', '浅色'), dark: t('Dark', '深色') }[choice]}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        <section className="settings-section" aria-labelledby="settings-composer-heading">
          <h2 id="settings-composer-heading">{t('Composer', '输入框')}</h2>
          <div className="settings-card">
            <div className="settings-row">
              <div className="settings-copy">
                <strong>{t('Suggested replies', '对话联想')}</strong>
                <span id="prediction-description">{t('After a reply, press Tab to use a suggestion or Esc to dismiss it.', 'Bot 回复后，在输入框里建议下一句。按 Tab 填入草稿，按 Esc 忽略。')}</span>
              </div>
              <button
                type="button"
                role="switch"
                className={`settings-switch${predictions ? ' is-on' : ''}`}
                aria-label={t('Suggested replies', '对话联想')}
                aria-describedby="prediction-description"
                aria-checked={predictions}
                onClick={() => onPredictionsChange(!predictions)}
              >
                <span className="settings-switch-knob" />
              </button>
            </div>
          </div>
        </section>

        {agents.length > 1 && (
          <section className="settings-section" aria-labelledby="settings-defaults-heading">
            <h2 id="settings-defaults-heading">{t('Defaults', '默认设置')}</h2>
            <div className="settings-card">
              <div className="settings-row">
                <div className="settings-copy">
                  <strong>{t('Default runtime', '默认引擎')}</strong>
                  <span>{t('Only applies to new teams. Existing Bots keep their settings.', '仅用于新建团队，已有 Bot 的设置保持不变。')}</span>
                </div>
                <div className="settings-segmented" aria-label={t('Default runtime', '默认引擎')}>
                  {agents.map((agent) => {
                    const selectable = defaultChoices.some((choice) => choice.id === agent.id)
                    return (
                      <button
                        key={agent.id}
                        type="button"
                        className={defaultProvider === agent.id ? 'selected' : ''}
                        data-tooltip-ignore="true"
                        aria-pressed={defaultProvider === agent.id}
                        disabled={!selectable}
                        onClick={() => onDefaultChange(agent.id)}
                      >
                        {agent.id === 'claude' ? 'Claude' : 'Codex'}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          </section>
        )}

        <section className="settings-section" aria-labelledby="settings-local-heading">
          <h2 id="settings-local-heading">{t('Bot runtimes', 'Bot 引擎')}</h2>
          <div className="settings-card">
            {agents.map((agent) => {
              const isEnabled = enabled[agent.id]
              const status = statusByAgent[agent.id]
              const statusLabel = agent.id === 'codex' && isEnabled && agent.available && !connected
                ? connected === undefined ? t('Checking…', '检测中…') : t('Not connected', '未连接')
                : providerStatus(agent, isEnabled, status)
              return (
                <div className="settings-row provider-row" key={agent.id}>
                  <div className="settings-copy">
                    <strong>{agent.name}</strong>
                    <span>{providerDescription(agent)}</span>
                    {agent.id === 'codex' && agent.available && isEnabled && connected === false && connection.notice}
                    {status?.state === 'exited' && status.detail && (
                      <span className="provider-error">{status.detail}</span>
                    )}
                  </div>
                  <div className="provider-control">
                    <span className={`provider-status${status?.state === 'exited' ? ' is-error' : ''}`}>
                      {statusLabel}
                    </span>
                    {agent.available ? (
                      <button
                        type="button"
                        role="switch"
                        className={`settings-switch${isEnabled ? ' is-on' : ''}`}
                        aria-label={`${isEnabled ? t('Disable', '停用') : t('Enable', '启用')} ${agent.name}`}
                        aria-checked={isEnabled}
                        disabled={providerChangesLocked}
                        onClick={() => onEnabledChange(agent.id, !isEnabled)}
                      >
                        <span className="settings-switch-knob" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="settings-action"
                        data-tooltip-ignore="true"
                        onClick={() => onOpenSetup(agent.id)}
                      >
                        {t('Setup guide', '配置指南')}
                      </button>
                    )}
                  </div>
                </div>
              )
            })}

            <div className="settings-row">
              <div className="settings-copy">
                <strong>{t('Check again', '重新检测')}</strong>
                <span>{t('Check local runtimes after installing or signing in.', '安装或登录后，重新检查本机引擎。')}</span>
              </div>
              <button
                type="button"
                className={`settings-action settings-rescan${scanning ? ' is-loading' : ''}`}
                data-tooltip-ignore="true"
                disabled={scanning}
                aria-busy={scanning}
                aria-label={scanning ? t('Checking', '正在检测') : t('Check again', '重新检测')}
                onClick={onRescan}
              >
                {scanning ? <span className="settings-action-spinner" aria-hidden="true" /> : t('Check', '检测')}
              </button>
            </div>
          </div>
        </section>

        {agents.some((agent) => agent.id === 'codex' && agent.available) && (
          <section className="settings-section" aria-labelledby="settings-codex-host-heading">
            <div className="settings-section-heading">
              <div>
                <h2 id="settings-codex-host-heading">{t('Codex tools', 'Codex 工具')}</h2>
                <p>{t('Skills use your local Codex settings and apply to all projects.', '读取本机 Codex 配置，技能开关对所有项目生效。')}</p>
              </div>
              <button
                type="button"
                className={`settings-action settings-rescan${loadingCapabilities ? ' is-loading' : ''}`}
                disabled={loadingCapabilities || changingCapability !== null}
                onClick={() => void refreshCapabilities()}
              >
                {loadingCapabilities ? <span className="settings-action-spinner" /> : t('Refresh', '刷新')}
              </button>
            </div>

            {capabilityError && <div className="settings-inline-error">{capabilityError}</div>}
            {capabilities && (
              <>
                <div className="capability-summary" aria-label={t('Codex tools overview', 'Codex 工具概览')}>
                  <span>
                    <strong>{capabilities.skills.length}</strong> {t('skills', '个技能')}
                  </span>
                  <span>
                    <strong>{capabilities.mcpServers.length}</strong> {t('MCP servers', '个 MCP 服务')}
                  </span>
                  <span>
                    <strong>{capabilities.appCount}</strong> {t('apps', '个应用')}
                  </span>
                </div>

                <details className="capability-details">
                  <summary>{t('Skills', '技能')} ({capabilities.skills.length})</summary>
                  <div className="settings-card capability-card">
                    {capabilities.skills.map((skill) => (
                      <div className="settings-row provider-row" key={skill.path}>
                        <div className="settings-copy">
                          <strong>${skill.name}</strong>
                          <span>{skill.description}</span>
                          {skill.pluginId && <span className="capability-source">{skill.pluginId}</span>}
                        </div>
                        <button
                          type="button"
                          role="switch"
                          className={`settings-switch${skill.enabled ? ' is-on' : ''}`}
                          aria-label={skill.name}
                          aria-checked={skill.enabled}
                          disabled={changingCapability !== null}
                          onClick={() =>
                            void mutate(`skill:${skill.path}`, () =>
                              window.openyak.setCodexSkillEnabled(skill.path, !skill.enabled),
                            )
                          }
                        >
                          <span className="settings-switch-knob" />
                        </button>
                      </div>
                    ))}
                  </div>
                </details>

                <details className="capability-details">
                  <summary>{t('MCP servers', 'MCP 服务')} ({capabilities.mcpServers.length})</summary>
                  <div className="settings-card capability-card">
                    {capabilities.mcpServers.map((server) => (
                      <div className="settings-row" key={server.name}>
                        <div className="settings-copy">
                          <strong>{server.name}</strong>
                          <span>
                            {server.toolCount} {t('tools', '个工具')}{server.pluginId ? ` · ${server.pluginId}` : ''}
                          </span>
                        </div>
                        <span className="provider-status">{server.status}</span>
                      </div>
                    ))}
                  </div>
                </details>

                {capabilities.errors.length > 0 && (
                  <div className="settings-inline-error">
                    {t('Some tools could not be loaded. ', '部分工具未能加载。')}{capabilities.errors.join(' · ')}
                  </div>
                )}
              </>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
