import { localizedTable, t } from '../locale'
import { ArchiveIcon } from '@phosphor-icons/react/dist/csr/Archive'
import { InfoIcon } from '@phosphor-icons/react/dist/csr/Info'
import { UsersIcon } from '@phosphor-icons/react/dist/csr/Users'
import { useEffect, useState, type FormEvent } from 'react'
import { TreeStructureIcon } from '@phosphor-icons/react/dist/csr/TreeStructure'
import type { Bot, TeamEngine } from '../../../shared/team'
import type { Project } from '../../../shared/protocol'
import { IconBookOpen, IconChat, IconChevronRight, IconFolder, IconPlus } from '../icons'
import { BotOptions, EnginePicker, Modal, Picker } from './common'
import { errorText, validManagers, type PortfolioProject, type Session } from './model'
import './management.css'

export function NewProject({
  onCreated,
  close,
  codexAvailable,
}: {
  onCreated: (project: Project, manual: boolean) => void
  close: () => void
  codexAvailable: boolean
}) {
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [manual, setManual] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const hint = manual
    ? t('Next, choose a template, copy a team or add members.', '下一步可选模板、复用团队或自定义成员。')
    : codexAvailable
      ? t('Your project lead and secretary will join automatically.', '项目负责人和秘书将自动加入。')
      : t('Enable Codex in Settings to add your project lead and secretary automatically.', '在设置中启用 Codex，项目负责人和秘书就会自动加入。')
  const pick = async () => {
    try {
      const directory = await window.openyak.pickDirectory()
      if (!directory) return
      setPath(directory)
      if (!name.trim()) setName(directory.split(/[\\/]/).filter(Boolean).pop() ?? '')
    } catch (err) {
      setError(errorText(err))
    }
  }
  const create = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !name.trim()) return
    setBusy(true)
    try {
      const project = await window.openyak.request<Project>(
        path ? 'project.create' : 'project.managed',
        path ? { path, name: name.trim() } : { name: name.trim() },
      )
      onCreated(project, manual)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={t('Create project', '新建项目')}
      onClose={close}
      pending={busy}
      error={error}
      onSubmit={create}
      footer={
        <>
          <button type="button" className="tm-action" disabled={busy} onClick={close}>
            {t('Cancel', '取消')}
          </button>
          <button className="tm-action primary" disabled={busy || !name.trim()}>
            {busy ? t('Creating…', '正在创建…') : t('Create project', '创建项目')}
          </button>
        </>
      }
    >
      <label>
        {t('Project name', '项目名称')}
        <input
          data-initial-focus
          required
          disabled={busy}
          maxLength={80}
          placeholder={t('e.g. Weekend Radio', '例如 周末电台')}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <p className="tm-sub tm-project-hint">{hint}</p>
      <details className="tm-details tm-advanced tm-project-options">
        <summary>
          <span>{t('More options', '更多选项')}</span>
          <small className="tm-name">{path || t('Folder and team', '项目目录与组队方式')}</small>
        </summary>
        <div className="tm-project-path">
          <div className="tm-row">
            <span>{t('Project folder', '项目目录')}</span>
            <button type="button" className="tm-link" disabled={busy} onClick={() => void pick()}>
              <IconFolder />
              {path ? t('Change folder', '更换目录') : t('Choose an existing folder', '选择已有目录')}
            </button>
          </div>
          <p className="tm-text tm-sub">{path || t('OpenYak will create a separate folder on this device.', 'OpenYak 会在本机为项目创建独立目录。')}</p>
          {path && (
            <button type="button" className="tm-link" disabled={busy} onClick={() => setPath('')}>
              {t('Use default folder', '恢复默认目录')}
            </button>
          )}
        </div>
        <label className="tm-check">
          {t('Build my own team', '自行组建团队')}
          <input
            type="checkbox"
            role="switch"
            disabled={busy}
            checked={manual}
            onChange={(event) => setManual(event.target.checked)}
          />
        </label>
      </details>
    </Modal>
  )
}

const templates = localizedTable(() => [
  { id: 'solo', name: t('Personal assistant', '单人助手'), description: t('One assistant to manage your goals', '由一位助手跟进目标'), icon: IconChat },
  { id: 'engineering', name: t('Product engineering', '产品研发'), description: t('CTO · PM · Developer · QA', 'CTO · PM · 开发 · QA'), icon: TreeStructureIcon },
  { id: 'editorial', name: t('Editorial team', '内容编辑部'), description: t('Editor · Planner · Writer · Fact-checker', '主编 · 策划 · 撰稿 · 核查'), icon: IconBookOpen },
])

export function Templates({
  session,
  portfolio,
  defaultEngine,
  onEdit,
}: {
  session: Session
  portfolio: PortfolioProject[]
  defaultEngine: TeamEngine
  onEdit: () => void
}) {
  const { data, navigate, mutate, busy, engines } = session
  const [choice, setEngine] = useState<TeamEngine>()
  const engine = choice ?? (engines.includes(defaultEngine) ? defaultEngine : (engines[0] ?? defaultEngine))
  const sources = portfolio.filter(
    (item) => item.project_id !== data.project_id && item.bots.some((b) => !b.archived),
  )
  const [source, setSource] = useState('')
  const canBootstrap = !data.bots.length && data.settings.enabled && engine === 'codex' && engines.includes(engine)
  const instantiate = async (params?: Record<string, unknown>) => {
    const next = await mutate(params ? 'team.template' : 'team.bootstrap', params ?? {})
    if (next) navigate('chat', next.settings.default_bot_id ?? undefined)
  }
  return (
    <div className="tm-page">
      <div className="tm-setup">
        <div className="tm-row">
          <h2>{t('Build your team', '组建团队')}</h2>
          <button className="tm-action" onClick={onEdit}>
            <IconPlus />
            {t('Custom Bot', '自定义 Bot')}
          </button>
        </div>
        <p className="tm-sub">{t('Choose a template. You can change roles and reporting lines later.', '先选一个模板，岗位和汇报关系随时可调。')}</p>
        <div className="tm-form tm-setup-engine">
          <EnginePicker value={engine} onChange={setEngine} engines={engines} />
        </div>
        <div className="tm-setup-list">
          {canBootstrap && (
            <button className="tm-template" disabled={busy} onClick={() => void instantiate()}>
              <UsersIcon size={20} />
              <span>
                <strong>{t('Default team', '默认团队')}</strong>
                <small>{t('Project lead · Secretary', '项目负责人 · 秘书')}</small>
              </span>
              <IconChevronRight size={16} />
            </button>
          )}
          {templates.map(({ id, icon: Icon, name, description }) => (
            <button
              className="tm-template"
              key={id}
              disabled={busy || !engines.includes(engine)}
              onClick={() => void instantiate({ template: id, engine })}
            >
              <Icon size={20} />
              <span>
                <strong>{name}</strong>
                <small>{description}</small>
              </span>
              <IconChevronRight size={16} />
            </button>
          ))}
        </div>
        <p className="tm-sub">
          {t(
            `Chat is read-only. For assigned goals, ${canBootstrap ? 'the project lead, ' : ''}assistants, developers, and writers can edit files in a separate working copy.`,
            `咨询只读。交办目标后，${canBootstrap ? '项目负责人、' : ''}助手、开发和撰稿可在独立副本中编辑文件。`,
          )}
        </p>
        {!!sources.length && (
          <div className="tm-form tm-setup-copy">
            <label>
              {t('Use a team from another project', '复用其他项目的组织结构')}
              <Picker value={source} onChange={(event) => setSource(event.target.value)}>
                <option value="">{t('Choose a project', '选择来源项目')}</option>
                {sources.map((item) => (
                  <option key={item.project_id} value={item.project_id}>
                    {item.name}
                  </option>
                ))}
              </Picker>
            </label>
            <button
              className="tm-action"
              disabled={!source || busy || !engines.includes(engine)}
              onClick={() => void instantiate({ source_project_id: source, engine })}
            >
              {t('Copy team', '复制团队')}
            </button>
            <span className="tm-sub">{t('Keeps roles, reporting lines, and the default contact. New Bots start with read-only access.', '保留成员职责、汇报关系和默认联系人。新成员默认只读。')}</span>
          </div>
        )}
      </div>
    </div>
  )
}

export function BotEditor({
  session,
  bot,
  managerId,
  close,
  error,
}: {
  session: Session
  bot?: Bot
  managerId?: string
  close: () => void
  error: string | null
}) {
  const { data, busy, engines, navigate, mutate } = session
  const [engine, setEngine] = useState<TeamEngine>(bot?.engine ?? engines[0] ?? 'codex')
  const [manager, setManager] = useState(bot?.manager_id ?? managerId ?? '')
  const [validation, setValidation] = useState('')
  const [archive, setArchive] = useState(false)
  const botId = bot?.id
  const [hasAccess, setHasAccess] = useState<boolean | null>(false)
  useEffect(() => {
    if (!botId) return
    let active = true
    void window.openyak
      .teamHost()
      .then(({ access }) => {
        if (active) setHasAccess(access?.bot_id === botId && access.project_id === data.project_id)
      })
      .catch(() => {
        if (active) setHasAccess(null)
      })
    return () => {
      active = false
    }
  }, [botId, data.project_id])
  const hasWork =
    bot &&
    (data.attempts.some((a) => a.bot_id === bot.id && ['running', 'queued'].includes(a.status)) ||
      data.work.some(
        (w) =>
          (w.bot_id === bot.id || w.reviewer_id === bot.id) &&
          !['accepted', 'cancelled'].includes(w.status) &&
          data.goals.some(
            (g) => g.id === w.goal_id && !['delivered', 'cancelled', 'paused'].includes(g.status),
          ),
      ))
  const managers = validManagers(data.bots, bot?.id)
  const extras = data.bots.filter((b) => !b.archived && b.id !== bot?.id && b.manager_id !== bot?.id)
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || archive) return
    const form = new FormData(event.currentTarget)
    const text = (key: string) => String(form.get(key) ?? '').trim()
    const fields = {
      name: text('name'),
      role: text('role'),
      brief: text('brief'),
      manager_id: manager || null,
      engine,
      model: text('model'),
      max_turns: Number(text('max_turns')),
      memory: text('memory'),
      write: form.has('write'),
      delegates: form.getAll('delegates').map(String),
    }
    if (!fields.name || !fields.role || !fields.brief) {
      setValidation(t('Enter a name, role, and responsibilities.', '请填写名字、岗位和职责。'))
      return
    }
    // An unchanged update would consume a revision and interrupt the Bot.
    if (
      bot &&
      (Object.keys(fields) as (keyof typeof fields)[]).every((key) =>
        key === 'delegates'
          ? fields.delegates.length === bot.delegates.length &&
            fields.delegates.every((id) => bot.delegates.includes(id))
          : fields[key] === bot[key],
      )
    ) {
      close()
      return
    }
    setValidation('')
    const next = await mutate(
      bot ? 'bot.update' : 'bot.create',
      bot ? { bot_id: bot.id, revision: bot.revision, bot: fields } : { bot: fields },
    )
    if (!next) return
    close()
    if (!bot) navigate('chat', next.bots.find((b) => !data.bots.some((other) => other.id === b.id))?.id)
  }
  const remove = async () => {
    if (!bot) return
    const next = await mutate('bot.archive', { bot_id: bot.id, revision: bot.revision })
    if (next) {
      close()
      navigate('roster')
    }
  }
  const toggleArchive = (confirm: boolean) => {
    setArchive(confirm)
    setValidation('')
    session.report(null)
  }
  return (
    <Modal
      title={archive ? t('Archive Bot', '归档成员') : bot ? t('Bot settings', 'Bot 设置') : t('New Bot', '新建 Bot')}
      onClose={archive ? () => toggleArchive(false) : close}
      error={validation || error}
      pending={busy}
      onSubmit={save}
      footer={
        archive ? (
          <>
            <button
              key="back"
              autoFocus
              type="button"
              className="tm-action"
              disabled={busy}
              onClick={() => toggleArchive(false)}
            >
              {t('Cancel', '取消')}
            </button>
            <button
              type="button"
              className="tm-action danger"
              disabled={busy}
              onClick={() => void remove()}
            >
              {busy ? t('Archiving…', '正在归档…') : t('Confirm archive', '确认归档')}
            </button>
          </>
        ) : (
          <>
            {bot && (
              <button
                type="button"
                className="tm-link tm-archive push"
                disabled={busy}
                onClick={() => toggleArchive(true)}
              >
                <ArchiveIcon size={16} />
                {t('Archive Bot', '归档成员')}
              </button>
            )}
            <button type="button" className="tm-action" disabled={busy} onClick={close}>
              {t('Cancel', '取消')}
            </button>
            <button
              type="submit"
              className="tm-action primary"
              disabled={busy || !engines.includes(engine)}
            >
              {busy ? t('Saving…', '正在保存…') : bot ? t('Save settings', '保存设置') : t('Create Bot', '创建 Bot')}
            </button>
          </>
        )
      }
    >
      {archive && bot && (
        <>
          {bot.system_role === 'secretary' && <p>{t('Project updates will stop. Restoring this contact will not restore deleted schedules.', '项目简报将停止。恢复秘书后，需要重新安排已删除的提醒与汇报。')}</p>}
          <p>{t(`Archive ${bot.name}?`, `确定归档「${bot.name}」吗？`)}</p>
          <p className="tm-sub">
            {t('Archived Bots stop receiving assignments. Reassign their direct reports and resolve any open goals first.', '归档后该成员将停止接收新任务。请先转移直属下属、处理未完成的目标。')}
            {data.schedules.some((s) => s.bot_id === bot.id) && t(' This will also cancel their recurring work.', '该成员的定期工作也会取消。')}
          </p>
        </>
      )}
      <fieldset className="tm-bot-fields" hidden={archive} disabled={archive || busy}>
        <div className="tm-grid">
          <label>
            {t('Name', '名字')}
            <input
              name="name"
              required
              data-initial-focus
              defaultValue={bot?.name}
              maxLength={60}
              placeholder={t('e.g. Jamie', '例如 乔安')}
            />
          </label>
          <label>
            {t('Role', '岗位')}
            <input
              name="role"
              required
              defaultValue={bot?.role}
              maxLength={60}
              placeholder={t('e.g. Product manager', '例如 产品经理')}
            />
          </label>
        </div>
        <label>
          {t('Responsibilities and acceptance criteria', '职责与验收要求')}
          <textarea
            name="brief"
            required
            defaultValue={bot?.brief}
            maxLength={8000}
            rows={2}
            placeholder={t('Describe what to deliver, how to check it, and when to report back', '描述工作范围、交付标准和需要汇报的情况')}
          />
        </label>
        <div className="tm-grid">
          <label>
            {t('Reports to', '向谁汇报')}
            <Picker value={manager} onChange={(event) => setManager(event.target.value)}>
              <option value="">{t('Me · Project owner', '我 · 项目所有者')}</option>
              <BotOptions bots={managers} allowPaused />
            </Picker>
          </label>
          <EnginePicker value={engine} engines={engines} onChange={setEngine} />
        </div>
        {bot && manager !== (bot.manager_id ?? '') && (
          <p className="tm-sub" role="status">
            {t('Changing managers leaves current goals in place. Reassign them in goal details.', '更换上级不会转交已有目标。如需交接，请在目标详情里改派。')}
          </p>
        )}
        <label className="tm-permission">
          <span>
            {t('Allow file edits', '允许编辑文件')}<small>{t('Only in the working copy for each goal', '仅限目标的独立工作副本')}</small>
          </span>
          <input type="checkbox" role="switch" name="write" defaultChecked={bot?.write} />
        </label>
        <label className="tm-bot-memory">
          {t('Bot memory', 'Bot 记忆')}
          <textarea
            name="memory"
            maxLength={8000}
            defaultValue={bot?.memory}
            rows={1}
            placeholder={t('Working preferences. Leave out secrets and API keys.', '记录工作习惯或偏好，请勿填写密钥')}
          />
        </label>
        <details
          className="tm-details tm-advanced"
          onToggle={(event) => {
            const section = event.currentTarget
            if (section.open) section.scrollIntoView({ block: 'nearest' })
          }}
        >
          <summary>
            {t('Advanced', '高级设置')} <small>{t('Model, limits and delegation', '模型、调用上限与委派')}</small>
          </summary>
          <div className="tm-grid">
            <label>
              {t('Model ID', '模型 ID')}
              <input name="model" maxLength={128} defaultValue={bot?.model} placeholder={t('Default model', '引擎默认')} />
            </label>
            <label>
              {t('Max runs per goal', '每个目标的调用上限')}
              <input
                name="max_turns"
                required
                type="number"
                min={1}
                max={100}
                defaultValue={bot?.max_turns ?? data.settings.max_turns}
              />
            </label>
          </div>
          {!!extras.length && <p className="tm-sub">{t('Also allow delegation to these Bots outside the reporting line', '除直属下属外，还可向以下成员派工')}</p>}
          <div className="tm-delegates">
            {extras.map((b) => (
              <label className="tm-check" key={b.id}>
                <input
                  type="checkbox"
                  name="delegates"
                  value={b.id}
                  defaultChecked={bot?.delegates.includes(b.id)}
                />
                {b.name} · {b.role}
              </label>
            ))}
          </div>
        </details>
        {(hasWork || (bot && hasAccess !== false)) && (
          <p className="tm-save-info" role="status">
            <InfoIcon size={16} />
            <span>
              {hasWork && t('Saving will interrupt the current run and may pause related goals.', '保存会中断当前调用，相关目标可能暂停。')}
              {hasAccess === null
                ? t(' If local access is enabled, turn it back on after saving.', '如已授权本机入口，保存后需重新开启。')
                : hasAccess && t('You will need to enable local access again.', '已授权的本机入口需重新开启。')}
            </span>
          </p>
        )}
      </fieldset>
    </Modal>
  )
}
