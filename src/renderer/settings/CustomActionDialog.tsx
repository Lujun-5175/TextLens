import { useEffect, useMemo, useRef, useState, type FormEvent, type JSX } from 'react'
import { Braces, RefreshCw, RotateCcw, X } from 'lucide-react'

import {
  DEFAULT_ACTION_PROMPTS,
  DEFAULT_SEARCH_ENGINE_ID,
  DEFAULT_SEARCH_ENGINES,
  TEXT_PLACEHOLDER,
  THINKING_LEVEL_LABELS,
  actionDiagramEnabled,
  aiActionKindSchema,
  clampThinkingMode,
  defaultThinkingLevel,
  detectModelThinking,
  isThinkingToggle,
  type ActionDefinition,
  type ActionKind,
  type ProviderProtocol,
  type PublicProviderSettings,
  type SearchEngineId,
  type ProviderModel,
  type ThinkingCapability,
  type ThinkingMode
} from '../../shared'
import { isLucideIconName } from '../components/lucideIconRegistry'
import { ActionIconPicker } from './ActionIconPicker'
import { Dialog } from '../components/Dialog'

const ACTION_KIND_NAMES: Readonly<Record<ActionKind, string>> = {
  copy: '复制',
  search: '搜索 / 打开网址',
  translate: '翻译',
  summary: '总结',
  explain: '解释',
  refine: '润色',
  ask: '问AI',
  custom: '自定义 AI'
}

function isAiKind(kind: ActionKind): boolean {
  return aiActionKindSchema.safeParse(kind).success
}

function resolveThinkingMode(choice: ModelChoice | null, mode: ThinkingMode): ThinkingMode {
  if (!choice) return 'off'
  if (isThinkingToggle(choice.thinkingCapability)) return mode === 'off' ? 'off' : 'medium'
  return clampThinkingMode(mode, choice.thinkingLevels)
}

function defaultPrompt(kind: ActionKind): string {
  if (
    kind === 'translate' ||
    kind === 'summary' ||
    kind === 'explain' ||
    kind === 'refine' ||
    kind === 'ask'
  ) {
    return DEFAULT_ACTION_PROMPTS[kind]
  }
  return DEFAULT_ACTION_PROMPTS.custom
}

export function promptAfterKindChange(
  currentKind: ActionKind,
  nextKind: ActionKind,
  prompt: string
): string {
  if (!isAiKind(nextKind)) return prompt

  const cleanPrompt = prompt.trim()
  const currentDefault = defaultPrompt(currentKind).trim()
  return !cleanPrompt || cleanPrompt === currentDefault ? defaultPrompt(nextKind) : prompt
}

export interface ActionEditorValue {
  name: string
  icon: string
  kind: ActionKind
  prompt?: string
  providerId?: string
  modelId?: string
  thinkingModel?: ProviderModel
  thinkingMode?: ThinkingMode
  searchEngineId?: SearchEngineId
  diagramEnabled?: boolean
}

interface ModelRoute {
  providerId: string
  modelId: string
}

function modelRouteValue(route: ModelRoute): string {
  return JSON.stringify([route.providerId, route.modelId])
}

function parseModelRoute(value: string): ModelRoute | null {
  if (!value) return null
  try {
    const parsed = JSON.parse(value) as unknown
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    ) {
      return { providerId: parsed[0], modelId: parsed[1] }
    }
  } catch {
    /* ignore */
  }
  return null
}

interface ModelChoice extends ModelRoute {
  value: string
  providerName: string
  modelName: string
  protocol: ProviderProtocol
  model: ProviderModel
  thinkingCapability: ThinkingCapability | null
  thinkingLevels: ReturnType<typeof detectModelThinking>['levels']
  supportsOff: boolean
}

export function CustomActionDialog({
  action,
  providers,
  onCancel,
  onSave
}: {
  action: ActionDefinition | null
  providers: readonly PublicProviderSettings[]
  onCancel: () => void
  onSave: (value: ActionEditorValue) => void
}): JSX.Element {
  const initialAi = action && 'prompt' in action ? action : null
  const initialSearchEngineId =
    action && action.kind === 'search' && 'searchEngineId' in action
      ? action.searchEngineId
      : DEFAULT_SEARCH_ENGINE_ID
  const [name, setName] = useState(action?.name ?? '')
  const [icon, setIcon] = useState(action?.icon ?? 'sparkles')
  const [kind, setKind] = useState<ActionKind>(action?.kind ?? 'custom')
  const [providerId, setProviderId] = useState(initialAi?.providerId ?? '')
  const [modelId, setModelId] = useState(initialAi?.modelId ?? '')
  const [thinkingMode, setThinkingMode] = useState<ThinkingMode>(initialAi?.thinkingMode ?? 'off')
  const [diagramEnabled, setDiagramEnabled] = useState(
    action ? actionDiagramEnabled(action) : false
  )
  const [searchEngineId, setSearchEngineId] = useState<SearchEngineId>(initialSearchEngineId)
  const [prompt, setPrompt] = useState(initialAi?.prompt ?? DEFAULT_ACTION_PROMPTS.custom)
  const [error, setError] = useState('')
  const [detectSummary, setDetectSummary] = useState('')
  const [detectedModels, setDetectedModels] = useState<Record<string, ProviderModel>>({})
  const nameRef = useRef<HTMLInputElement>(null)
  // Remember the last enabled level so re-enabling thinking does not fall back
  // to the model default after a temporary off.
  const lastThinkingModeRef = useRef<ThinkingMode>(thinkingMode !== 'off' ? thinkingMode : 'off')
  useEffect(() => {
    if (thinkingMode !== 'off') lastThinkingModeRef.current = thinkingMode
  }, [thinkingMode])

  const enabledProviders = useMemo(
    () => providers.filter((provider) => provider.enabled !== false),
    [providers]
  )

  const modelGroups = useMemo(() => {
    return enabledProviders
      .filter((provider) => provider.models.length > 0)
      .map((provider) => {
        const protocol = provider.protocol ?? 'openAiChat'
        return {
          id: provider.id,
          name: provider.name,
          keyConfigured: provider.keyConfigured,
          choices: provider.models.map<ModelChoice>((model) => {
            const value = modelRouteValue({ providerId: provider.id, modelId: model.id })
            const detected = detectModelThinking(model.id, protocol, provider.baseUrl)
            const override = detectedModels[value]
            const useStored = model.thinkingCapability?.source === 'explicit'
              || model.thinkingCapability?.source === 'manual'
            const thinkingCapability = override
              ? override.thinkingCapability ?? null
              : useStored ? model.thinkingCapability! : detected.capability
            const storedLevels = override?.thinkingLevels
              ?? (useStored || (!model.thinkingCapability && !detected.capability && model.thinkingLevels.length > 0)
                ? model.thinkingLevels : detected.levels)
            const thinkingLevels = isThinkingToggle(thinkingCapability) ? ['medium' as const] : storedLevels
            return {
              providerId: provider.id,
              modelId: model.id,
              providerName: provider.name,
              modelName: model.name,
              protocol,
              thinkingLevels,
              model: override ?? model,
              thinkingCapability,
              supportsOff: thinkingCapability?.supportsOff ?? true,
              value
            }
          })
        }
      })
  }, [enabledProviders, detectedModels])

  const modelChoices = useMemo(
    () => modelGroups.flatMap((group) => group.choices),
    [modelGroups]
  )

  const selectedChoice = useMemo(() => {
    if (!providerId || !modelId) return null
    return modelChoices.find(
      (choice) => choice.providerId === providerId && choice.modelId === modelId
    ) ?? null
  }, [modelChoices, modelId, providerId])

  // A route can point at a provider that was disabled (or a model it no
  // longer lists). Keep the stored route visible instead of showing an empty
  // select, and do not rewrite the action's thinking preference.
  const unavailableRoute = useMemo(() => {
    if (selectedChoice || !providerId || !modelId) return null
    const provider = providers.find((item) => item.id === providerId)
    const model = provider?.models.find((item) => item.id === modelId)
    return {
      providerName: provider?.name ?? providerId,
      disabled: provider?.enabled === false,
      modelName: model?.name ?? modelId
    }
  }, [modelId, providerId, providers, selectedChoice])

  const modelSelectValue = providerId && modelId
    ? modelRouteValue({ providerId, modelId })
    : ''

  const thinkingLevels = selectedChoice?.thinkingLevels ?? []
  const toggleOnly = isThinkingToggle(selectedChoice?.thinkingCapability)

  const autoDetect = (): void => {
    if (!selectedChoice) return
    const provider = enabledProviders.find((item) => item.id === selectedChoice.providerId)
    const detected = detectModelThinking(selectedChoice.modelId, selectedChoice.protocol, provider?.baseUrl)
    setDetectedModels((current) => ({
      ...current,
      [selectedChoice.value]: {
        ...selectedChoice.model,
        thinkingLevels: detected.levels,
        thinkingCapability: detected.capability ?? undefined,
        thinkingDefault: defaultThinkingLevel(detected.levels)
      }
    }))
    setThinkingMode((current) => isThinkingToggle(detected.capability)
      ? current === 'off' ? 'off' : 'medium'
      : clampThinkingMode(current, detected.levels))
    const detectedLevels = isThinkingToggle(detected.capability)
      ? ['medium' as const]
      : detected.levels
    const scope = '这是启发式识别（按模型 ID 与协议推断），保存设置后生效；识别结果会写回该服务商的模型设置，并影响其它工具使用该模型时可选的档位。'
    if (isThinkingToggle(detected.capability)) {
      setDetectSummary(`已识别为仅支持开关的思考模型，不提供可调档位。${scope}`)
    } else if (detectedLevels.length > 0) {
      setDetectSummary(
        `已识别出 ${detectedLevels.length} 个思考档位：${detectedLevels
          .map((level) => THINKING_LEVEL_LABELS[level])
          .join('、')}。${scope}`
      )
    } else {
      setDetectSummary(`未发现可调节档位。${scope}`)
    }
  }

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    const cleanName = name.trim()
    const cleanPrompt = prompt.trim()
    if (!cleanName) return setError('请输入动作名称')
    if (cleanName.length > 40) return setError('动作名称不能超过 40 个字符')
    if (!isLucideIconName(icon)) return setError('请选择有效的 Lucide 图标')

    if (isAiKind(kind)) {
      if (!cleanPrompt.includes(TEXT_PLACEHOLDER)) {
        return setError(`提示词必须包含 ${TEXT_PLACEHOLDER}`)
      }
      if (cleanPrompt.length > 10_000) return setError('提示词不能超过 10,000 个字符')
      // Without a resolvable model choice (disabled provider / removed model)
      // the stored thinking preference is kept as-is instead of silently
      // becoming "off".
      const resolvedThinkingMode = selectedChoice
        ? resolveThinkingMode(selectedChoice, thinkingMode)
        : providerId && modelId
          ? thinkingMode
          : 'off'
      onSave({
        name: cleanName,
        icon,
        kind,
        prompt: cleanPrompt,
        providerId,
        modelId,
        thinkingMode: resolvedThinkingMode,
        ...(kind === 'ask' ? {} : { diagramEnabled }),
        ...(selectedChoice && detectedModels[selectedChoice.value] ? { thinkingModel: detectedModels[selectedChoice.value] } : {})
      })
      return
    }
    if (kind === 'search') {
      onSave({ name: cleanName, icon, kind, searchEngineId })
      return
    }
    onSave({ name: cleanName, icon, kind })
  }

  const insertPlaceholder = (): void => {
    const textarea = document.getElementById('action-prompt') as HTMLTextAreaElement | null
    if (!textarea) return setPrompt((value) => `${value}${TEXT_PLACEHOLDER}`)
    const start = textarea.selectionStart
    const end = textarea.selectionEnd
    setPrompt((value) => `${value.slice(0, start)}${TEXT_PLACEHOLDER}${value.slice(end)}`)
    requestAnimationFrame(() => {
      const position = start + TEXT_PLACEHOLDER.length
      textarea.focus()
      textarea.setSelectionRange(position, position)
    })
  }

  const changeKind = (next: ActionKind): void => {
    const nextPrompt = promptAfterKindChange(kind, next, prompt)
    setPrompt(nextPrompt)
    setKind(next)
    // Keep the per-action default in sync with the kind the dialog will save:
    // a new Explain draws, a custom action only opts in when its prompt uses
    // the explain-shaped input.
    setDiagramEnabled(
      next === 'explain'
      || (next === 'custom' && nextPrompt.includes('<explain_input>'))
    )
    setError('')
  }

  const changeModelRoute = (value: string): void => {
    setDetectSummary('')
    const route = parseModelRoute(value)
    if (!route) {
      setProviderId('')
      setModelId('')
      setThinkingMode('off')
      return
    }
    const choice = modelChoices.find(
      (item) => item.providerId === route.providerId && item.modelId === route.modelId
    )
    setProviderId(route.providerId)
    setModelId(route.modelId)
    setThinkingMode((current) => resolveThinkingMode(choice ?? null, current))
  }

  return (
    <Dialog className="dialog-card--action" labelledBy="action-dialog-title" initialFocusRef={nameRef} onClose={onCancel}>
        <header className="dialog-header">
          <div>
            <h2 id="action-dialog-title">{action ? '编辑动作' : '添加动作'}</h2>
            <p>
              {kind === 'search'
                ? '搜索动作可选择默认搜索引擎；选中网址时仍会直接打开。'
                : isAiKind(kind)
                  ? '同一种动作可以添加多次，并分别绑定服务商、模型和提示词。'
                  : '可调整名称、类型与图标；本地动作无需配置模型。'}
            </p>
          </div>
          <button className="icon-button" type="button" aria-label="关闭" onClick={onCancel}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <form className="dialog-form" onSubmit={submit}>
          <div className={`dialog-form-grid${action ? ' dialog-form-grid--single' : ''}`}>
            <label className="field">
              <span className="field__label">动作名称</span>
              <input
                ref={nameRef}
                className="control"
                value={name}
                maxLength={40}
                placeholder="例如：翻译成日语"
                onChange={(event) => {
                  setName(event.target.value)
                  setError('')
                }}
              />
            </label>
            {!action && (
              <label className="field">
                <span className="field__label">动作类型</span>
                <select
                  className="control"
                  value={kind}
                  onChange={(event) => changeKind(event.target.value as ActionKind)}
                >
                  {Object.entries(ACTION_KIND_NAMES).map(([value, label]) => (
                    <option value={value} key={value}>{label}</option>
                  ))}
                </select>
              </label>
            )}
          </div>

          <label className="field">
            <span className="field__label">图标</span>
            <ActionIconPicker value={icon} onChange={(value) => {
              setIcon(value)
              setError('')
            }} />
          </label>

          {kind === 'search' && (
            <label className="field">
              <span className="field__label">默认搜索引擎</span>
              <select
                className="control"
                value={searchEngineId}
                onChange={(event) => {
                  setSearchEngineId(event.target.value as SearchEngineId)
                  setError('')
                }}
              >
                {DEFAULT_SEARCH_ENGINES.map((engine) => (
                  <option value={engine.id} key={engine.id}>{engine.name}</option>
                ))}
              </select>
              <span className="field__hint">划词搜索普通文字时使用该引擎；选中网址、域名或 IP 时直接打开。</span>
            </label>
          )}

          {isAiKind(kind) && (
            <>
              <label className="field">
                <span className="field__label">模型</span>
                <select
                  className="control"
                  aria-label="模型"
                  value={modelSelectValue}
                  onChange={(event) => changeModelRoute(event.target.value)}
                >
                  <option value="">尚未选择</option>
                  {unavailableRoute && (
                    <optgroup
                      label={unavailableRoute.disabled
                        ? `${unavailableRoute.providerName}（已停用）`
                        : `${unavailableRoute.providerName}（不可用）`}
                    >
                      <option value={modelSelectValue} disabled>
                        {unavailableRoute.disabled ? '（已停用）' : '（不可用）'}
                        {unavailableRoute.modelName}
                      </option>
                    </optgroup>
                  )}
                  {modelGroups.map((group) => (
                    <optgroup
                      key={group.id}
                      label={group.keyConfigured ? group.name : `${group.name}（未配置密钥）`}
                    >
                      {group.choices.map((choice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.modelName}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <span className="field__hint">
                  已启用的服务商与其模型列在同一列表中；可在「服务商」中关闭不需要的服务商。
                </span>
                {unavailableRoute?.disabled && (
                  <span className="field__hint field__hint--error" role="alert">
                    该动作绑定的服务商「{unavailableRoute.providerName}」已停用，使用此动作会失败；请启用该服务商或改选模型。思考设置保持原值，不会自动关闭。
                  </span>
                )}
              </label>

              {selectedChoice && (
                <div className="field action-thinking-settings">
                  <div className="action-thinking-heading">
                    <span className="field__label">模型思考</span>
                    <button className="button button--quiet" type="button" onClick={autoDetect}>
                      <RefreshCw size={12} />重新自动识别
                    </button>
                  </div>
                  {detectSummary && (
                    <p className="field__hint action-detect-summary" role="status">{detectSummary}</p>
                  )}
                  {thinkingLevels.length > 0 ? (
                    <>
                      <label className="model-thinking-toggle">
                        <input type="checkbox" role="switch" aria-label="启用思考"
                          checked={resolveThinkingMode(selectedChoice, thinkingMode) !== 'off'}
                          onChange={(event) => {
                            if (!event.target.checked) {
                              setThinkingMode('off')
                              return
                            }
                            const remembered = resolveThinkingMode(
                              selectedChoice,
                              lastThinkingModeRef.current
                            )
                            setThinkingMode(remembered !== 'off'
                              ? remembered
                              : resolveThinkingMode(
                                  selectedChoice,
                                  defaultThinkingLevel(thinkingLevels) ?? 'off'
                                ))
                          }} />
                        启用思考
                      </label>
                      <label className="field">
                        <span className="field__label">思考强度</span>
                        <select className="control" aria-label="思考强度"
                          value={resolveThinkingMode(selectedChoice, thinkingMode)}
                          onChange={(event) => setThinkingMode(event.target.value as ThinkingMode)}>
                          <option value="off">{selectedChoice.supportsOff ? '关闭思考（更快首字）' : '关闭思考（使用最低支持档位）'}</option>
                          {!toggleOnly && <option value="auto">自动选择档位</option>}
                          {thinkingLevels.map((level) => (
                            <option key={level} value={level}>
                              {toggleOnly ? '启用（模型默认）' : level === 'xhigh' && selectedChoice.thinkingCapability?.dialect === 'reasoningEffortMax' ? '最高' : THINKING_LEVEL_LABELS[level]}
                            </option>
                          ))}
                        </select>
                      </label>
                      <span className="field__hint">
                        仅应用于当前工具；其他工具使用同一模型时可设置不同档位。
                        {!selectedChoice.supportsOff && '该模型无法完全关闭思考，关闭时使用最低支持档位。'}
                        {toggleOnly && '该模型支持开关，不提供可调强度。'}
                      </span>
                    </>
                  ) : (
                    <span className="field__hint">
                      {selectedChoice.thinkingCapability?.supportsOff === false
                        ? '该模型固定开启思考，不支持关闭或调节档位。'
                        : '未识别到可调节的思考能力，可重新自动识别。'}
                    </span>
                  )}
                </div>
              )}

              {kind !== 'ask' && (
                <div className="field action-diagram-settings">
                  <label className="model-thinking-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label="允许 SVG 配图"
                      checked={diagramEnabled}
                      onChange={(event) => setDiagramEnabled(event.target.checked)}
                    />
                    允许 SVG 配图
                  </label>
                  <span className="field__hint">
                    解释、机制、流程或对比类内容可让模型附一张 SVG；关闭后不再追加图示规则。
                  </span>
                </div>
              )}

              <label className="field">
                <span className="field__label dialog-prompt-label">
                  提示词
                  <span className="dialog-prompt-tools">
                    <button
                      className="prompt-reset-button"
                      type="button"
                      aria-label="恢复默认提示词"
                      disabled={prompt.trim() === defaultPrompt(kind).trim()}
                      onClick={() => {
                        setPrompt(defaultPrompt(kind))
                        setError('')
                      }}
                    >
                      <RotateCcw size={13} aria-hidden="true" />
                      恢复默认提示词
                    </button>
                    <button className="placeholder-button" type="button" onClick={insertPlaceholder}>
                      <Braces size={13} aria-hidden="true" />
                      插入 {TEXT_PLACEHOLDER}
                    </button>
                  </span>
                </span>
                <textarea
                  id="action-prompt"
                  className="control dialog-prompt"
                  aria-label="提示词"
                  value={prompt}
                  maxLength={10_000}
                  spellCheck={false}
                  onChange={(event) => {
                    setPrompt(event.target.value)
                    setError('')
                  }}
                />
                <span className="field__hint">
                  默认提示词可以直接修改；恢复默认后需保存设置才会生效；{TEXT_PLACEHOLDER} 会替换为选中文本。
                </span>
              </label>
            </>
          )}

          {error && <div className="notice notice--error" role="alert">{error}</div>}
          <footer className="dialog-actions">
            <button className="button" type="button" onClick={onCancel}>取消</button>
            <button className="button button--primary" type="submit">
              {action ? '保存修改' : '添加动作'}
            </button>
          </footer>
        </form>
    </Dialog>
  )
}
