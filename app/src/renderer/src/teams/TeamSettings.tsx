import { localizedTable, t } from '../locale'
import { useEffect, useState, type FormEvent } from 'react'
import type { Project, TeamHostPatch, TeamHostState } from '../../../shared/protocol'
import { IconCopy } from '../icons'
import { BotOptions, Picker } from './common'
import { ProjectSettings, type ProjectSettingsProps } from './ProjectSettings'
import { botName, type Session } from './model'

const numeric = localizedTable(() => [
  ['concurrency', t('Concurrent runs', '同时执行数'), 1, 6],
  ['max_turns', t('Max runs per goal', '每个目标的调用上限'), 1, 100],
  ['max_minutes', t('Time limit (minutes)', '运行时间上限（分钟）'), 1, 1440],
  ['max_ktokens', t('Token limit per goal (thousands, 0 = none)', '每个目标的 token 上限（千，0 为不限）'), 0, 100000],
  ['max_rework', t('Automatic revisions', '自动返工次数'), 0, 5],
  ['max_depth', t('Delegation depth', '委派层数'), 1, 8],
] as const)

function quotePath(file: string) {
  const escape = navigator.platform.startsWith('Win') ? "''" : "'\\''"
  return "'" + file.replaceAll("'", escape) + "'"
}

function HostSettings({ session, projects }: { session: Session; projects: Project[] }) {
  const { report, data } = session
  const [host, setHost] = useState<TeamHostState | null>(null)
  const [saving, setSaving] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let live = true
    void window.openyak
      .teamHost()
      .then((state) => {
        if (live) setHost(state)
      })
      .catch(report)
    return () => {
      live = false
    }
  }, [report, data.seq])
  const change = async (patch: TeamHostPatch) => {
    setSaving(true)
    setCopied(false)
    try {
      setHost(await window.openyak.setTeamHost(patch))
    } catch (err) {
      report(err)
    } finally {
      setSaving(false)
    }
  }
  if (!host) return null
  const { access } = host
  const sameProject = access?.project_id === data.project_id
  const currentName = projects.find((project) => project.id === access?.project_id)?.name
  const grant = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void change({
      access: {
        project_id: data.project_id,
        bot_id: String(form.get('bot')),
        allow_goals: form.has('allow_goals'),
      },
    })
  }
  const command = access && `node app/scripts/openyak-team.mjs --access ${quotePath(access.file)} status`
  return (
    <>
      <section className="tm-form tm-option-group tm-host-options">
        <h3>{t('Background activity', '本机后台服务')}</h3>
        <label className="tm-check">
          {t('Keep OpenYak running when the window closes', '关闭窗口后在后台继续运行 OpenYak')}
          <input
            type="checkbox"
            role="switch"
            checked={host.background}
            disabled={saving}
            onChange={(e) => void change({ background: e.target.checked })}
          />
        </label>
        <p className="tm-sub">{t('All projects pause when you quit OpenYak or your computer sleeps.', '适用于所有项目。退出应用或电脑休眠时，后台工作会暂停。')}</p>
        <label className="tm-check">
          {t('Send desktop notifications', '发送桌面通知')}
          <input
            type="checkbox"
            role="switch"
            checked={host.notifications}
            disabled={saving}
            onChange={(e) => void change({ notifications: e.target.checked })}
          />
        </label>
      </section>
      <section className="tm-form tm-option-group">
        <div className="tm-row">
          <h3>{t('Local CLI access', '本机消息入口')}</h3>
          <span className="tm-sub">{access ? t('On', '已开启') : t('Off', '未开启')}</span>
        </div>
        <p className="tm-sub">
          {t('Local programs can message one member via CLI using your model credits. Quitting OpenYak or replacing access revokes authorization.', '本机程序可通过 CLI 咨询一位成员，会消耗模型额度。退出应用或更换入口将撤销授权。')}
        </p>
        {access && (
          <div className="tm-form-group">
            <p>
              {currentName || t('Another project', '其他项目')}
              {sameProject && ' · ' + botName(data, access.bot_id)} ·{' '}
              {access.allow_goals ? t('Chat and assign goals', '可咨询和交办') : t('Chat only', '仅咨询')}
            </p>
            {sameProject && command && (
              <>
                <p className="tm-sub">
                  {t(
                    'Keep the access file private. It contains credentials. Run the command below from the root of the OpenYak repository. ' +
                    'The status command only shows chats and goals started with this access. To send a message, replace status with ask "question"' +
                    (access.allow_goals ? ' or assign "goal".' : '.'),
                    '授权文件包含私密凭据，请妥善保管。在 OpenYak 仓库根目录运行下方命令。status 仅显示通过本次授权发起的咨询与目标。将 status 换成 ask "问题" ' +
                    (access.allow_goals ? '或 assign "目标" ' : '') + '即可发送消息。',
                  )}
                </p>
                <code className="tm-command">{command}</code>
                <button
                  type="button"
                  className="tm-link"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(command)
                      .then(() => setCopied(true))
                      .catch(report)
                  }
                >
                  <IconCopy />
                  {copied ? t('Copied', '已复制') : t('Copy command', '复制命令')}
                </button>
              </>
            )}
            <button
              type="button"
              className="tm-action danger"
              disabled={saving}
              onClick={() => void change({ access: null })}
            >
              {t('Revoke access', '关闭入口')}
            </button>
          </div>
        )}
        <form className="tm-form tm-access-form" key={access?.file ?? 'new'} onSubmit={grant}>
          <label className="tm-setting-pair">
            {t('Contact for local programs', '本机程序联系人')}
            <Picker
              name="bot"
              required
              defaultValue={sameProject ? access.bot_id : (data.settings.default_bot_id ?? '')}
            >
              <option value="">{t('Choose a Bot', '选择成员')}</option>
              <BotOptions bots={data.bots} />
            </Picker>
          </label>
          <label className="tm-check">
            <input type="checkbox" name="allow_goals" />
            {t('Allow programs to assign goals using your model credits', '允许新建目标并消耗本机模型额度')}
          </label>
          <div>
            <button className="tm-action" disabled={saving || !data.settings.enabled}>
              {access ? t('Replace and revoke previous access', '替换授权并撤销旧入口') : t('Enable local access', '开启本机入口')}
            </button>
          </div>
        </form>
      </section>
    </>
  )
}

export function TeamConfig({
  session,
  project,
  projects,
  onUpdated,
  onDeleted,
}: ProjectSettingsProps & { projects: Project[] }) {
  const { data, busy, mutate } = session
  const { settings } = data
  const [saved, setSaved] = useState(false)
  const configure = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const updated = await mutate('team.configure', {
      settings: {
        default_bot_id: form.get('contact') || null,
        memory: String(form.get('memory') ?? '').trim(),
        ...Object.fromEntries(numeric.map(([key]) => [key, Number(form.get(key))])),
      },
    })
    if (updated) setSaved(true)
  }
  return (
    <div className="tm-page tm-project-options-page">
      <ProjectSettings project={project} session={session} onUpdated={onUpdated} onDeleted={onDeleted} />
      <form className="tm-form tm-option-group" onChange={() => setSaved(false)} onSubmit={configure}>
        <label className="tm-setting-pair">
          {t('Default contact', '默认联系人')}
          <Picker name="contact" defaultValue={settings.default_bot_id ?? ''}>
            <option value="">{t('Automatic', '由项目选择')}</option>
            <BotOptions bots={data.bots} />
          </Picker>
        </label>
        <label>
          {t('Shared project memory', '项目共享记忆')}
          <textarea
            name="memory"
            maxLength={8000}
            rows={2}
            defaultValue={settings.memory}
            placeholder={t('Add shared guidelines, terms, or project details. Leave out API keys and other secrets.', '团队可以共享的规则、术语或项目事实，不要填写密钥。')}
          />
        </label>
        <details className="tm-details tm-run-limits" onInvalid={event => { event.currentTarget.open = true }}>
          <summary>
            {t('Run limits', '执行限制')}
            <small>{t('Concurrency, duration, retries and delegation', '并发、时长、返工与委派')}</small>
          </summary>
          <div className="tm-limits">
            {numeric.map(([key, label, min, max]) => (
              <label key={key}>
                {label}
                <input name={key} type="number" min={min} max={max} required defaultValue={settings[key]} />
              </label>
            ))}
          </div>
          <p className="tm-sub">{t('Members can have individual limits. Runs count against the signed-in account’s quota.', '成员可单独设置调用上限。运行会使用本机登录账号的额度。')}{' '}{t('Limits are checked before each run starts. Tokens read again from the cache are not counted.', '每次运行开始前会检查上限。从缓存重复读取的 token 不计入。')}</p>
        </details>
        <div className="tm-actions end">
          {saved && (
            <span role="status" className="tm-sub">
              {t('Team settings saved', '团队设置已保存')}
            </span>
          )}
          <button className="tm-action primary" disabled={busy}>
            {t('Save team settings', '保存团队设置')}
          </button>
        </div>
      </form>
      <HostSettings key={project.path} session={session} projects={projects} />
      <section className="tm-form tm-option-group tm-team-toggle">
        <h3>{t('Team mode', '团队模式')}</h3>
        <p className="tm-sub">
          {t('Disabling the team stops chats, pauses goals, and revokes local access. Resume each goal after you enable the team again.', '停用后停止咨询、暂停目标并撤销本机入口。重新启用后请逐个恢复目标。')}
          {data.schedules.some((s) => s.enabled) && t(' Enabled recurring work will resume automatically.', '已开启的定期工作会自动继续。')}
        </p>
        <div>
          <button
            className="tm-action"
            disabled={busy}
            onClick={() =>
              void mutate('team.configure', {
                settings: { enabled: !settings.enabled },
              })
            }
          >
            {settings.enabled ? t('Disable team', '停用团队') : t('Enable team', '启用团队')}
          </button>
        </div>
      </section>
    </div>
  )
}
