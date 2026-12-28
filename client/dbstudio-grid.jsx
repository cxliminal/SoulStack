import React, { useMemo, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  Filter,
  KeyRound,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react'
import { FILTER_OPERATORS, computeCellAggregates, formatCellPlain } from '../shared/dbstudio.mjs'
import { Busy } from './common'
import { Modal } from './page-shell'

function pkKeyOf(row, columns, primaryKeys) {
  const obj = {}
  for (const pk of primaryKeys) {
    const idx = columns.findIndex((c) => c.name === pk)
    obj[pk] = idx >= 0 ? row[idx] : null
  }
  return { key: JSON.stringify(obj), pk: obj }
}

export function DataGridView({
  mode = 'result', // 'table' | 'result'
  columns = [],
  rows = [],
  primaryKeys = [],
  isView = false,
  readOnly = true,
  loading = false,
  durationMs = null,
  truncated = false,
  page = 1,
  pageSize = 100,
  hasNextPage = false,
  estimatedTotal = null,
  exactTotal = null,
  sort = null,
  filters = [],
  customWhere = '',
  onChangeSort,
  onApplyFilters,
  onPageChange,
  onCountExact,
  onRefresh,
  onSubmitEdits,
  onPreviewEdits,
  onJumpForeignKey,
  onInspectCell,
  onExport,
  onOpenImport,
}) {
  const [selectedCells, setSelectedCells] = useState([]) // [{ r, c, value }]
  const [showFilterBar, setShowFilterBar] = useState(false)
  const [draftFilters, setDraftFilters] = useState(filters)
  const [draftWhere, setDraftWhere] = useState(customWhere)
  const [showExportMenu, setShowExportMenu] = useState(false)

  // Staged inline edits (DataGrip Pending Changes queue!)
  const [pendingUpdates, setPendingUpdates] = useState({}) // pkKey -> { pk, changes: {col: val}, original: {col: val} }
  const [pendingDeletes, setPendingDeletes] = useState({}) // pkKey -> { pk, original }
  const [pendingInserts, setPendingInserts] = useState([]) // [{ tempId, values: {} }]
  const [editingCell, setEditingCell] = useState(null) // { rowKey, isInsert, insertIdx, colName, value, isNull }
  const [previewSql, setPreviewSql] = useState(null)
  const [submitting, setSubmitting] = useState(false)

  const canEdit = mode === 'table' && !readOnly && !isView && primaryKeys.length > 0
  const pendingCount =
    Object.keys(pendingUpdates).length + Object.keys(pendingDeletes).length + pendingInserts.length

  const aggregates = useMemo(() => {
    if (!selectedCells.length) return null
    return computeCellAggregates(selectedCells.map((s) => s.value))
  }, [selectedCells])

  const toggleSelectCell = (r, c, value, multi) => {
    setSelectedCells((prev) => {
      if (!multi) return [{ r, c, value }]
      const exists = prev.some((x) => x.r === r && x.c === c)
      return exists ? prev.filter((x) => !(x.r === r && x.c === c)) : [...prev, { r, c, value }]
    })
  }

  const selectWholeColumn = (cIdx) => {
    setSelectedCells(rows.map((row, rIdx) => ({ r: rIdx, c: cIdx, value: row[cIdx] })))
  }

  const startEdit = (row, rIdx, col, cIdx) => {
    if (!canEdit || !col.editable) return
    const { key } = pkKeyOf(row, columns, primaryKeys)
    if (pendingDeletes[key]) return
    const staged = pendingUpdates[key]?.changes
    const curVal = staged && col.name in staged ? staged[col.name] : row[cIdx]
    if (curVal && typeof curVal === 'object' && (curVal.__dbType === 'binary' || curVal.__dbType === 'truncated_text')) {
      return
    }
    setEditingCell({
      rowKey: key,
      isInsert: false,
      colName: col.name,
      origValue: row[cIdx],
      pk: pkKeyOf(row, columns, primaryKeys).pk,
      value: curVal === null || curVal === undefined ? '' : typeof curVal === 'object' ? JSON.stringify(curVal) : String(curVal),
      isNull: curVal === null || curVal === undefined,
    })
  }

  const commitInlineEdit = (asNull = false) => {
    if (!editingCell) return
    const nextVal = asNull ? null : editingCell.value
    if (editingCell.isInsert) {
      setPendingInserts((prev) =>
        prev.map((ins, i) =>
          i === editingCell.insertIdx ? { ...ins, values: { ...ins.values, [editingCell.colName]: nextVal } } : ins,
        ),
      )
    } else {
      setPendingUpdates((prev) => {
        const cur = prev[editingCell.rowKey] || { pk: editingCell.pk, changes: {}, original: {} }
        const nextChanges = { ...cur.changes, [editingCell.colName]: nextVal }
        const nextOriginal = { ...cur.original }
        if (!(editingCell.colName in nextOriginal)) nextOriginal[editingCell.colName] = editingCell.origValue
        if (nextVal === nextOriginal[editingCell.colName]) {
          delete nextChanges[editingCell.colName]
          delete nextOriginal[editingCell.colName]
        }
        const out = { ...prev }
        if (!Object.keys(nextChanges).length) delete out[editingCell.rowKey]
        else out[editingCell.rowKey] = { pk: cur.pk, changes: nextChanges, original: nextOriginal }
        return out
      })
    }
    setEditingCell(null)
  }

  const toggleDeleteRow = (row) => {
    if (!canEdit) return
    const { key, pk } = pkKeyOf(row, columns, primaryKeys)
    setPendingDeletes((prev) => {
      const next = { ...prev }
      if (next[key]) {
        delete next[key]
      } else {
        const original = {}
        columns.forEach((c, idx) => {
          if (!primaryKeys.includes(c.name) && !(row[idx] && typeof row[idx] === 'object' && row[idx].__dbType)) {
            original[c.name] = row[idx]
          }
        })
        next[key] = { pk, original }
      }
      return next
    })
  }

  const addNewRow = () => {
    if (!canEdit) return
    setPendingInserts((prev) => [...prev, { tempId: Date.now() + Math.random(), values: {} }])
  }

  const clearPending = () => {
    setPendingUpdates({})
    setPendingDeletes({})
    setPendingInserts([])
    setEditingCell(null)
    setPreviewSql(null)
  }

  const buildMutationPayload = () => ({
    inserts: pendingInserts.map((i) => ({ values: i.values })),
    updates: Object.values(pendingUpdates),
    deletes: Object.values(pendingDeletes),
  })

  const handleOpenPreview = async () => {
    if (!pendingCount || !onPreviewEdits) return
    setSubmitting(true)
    try {
      const res = await onPreviewEdits(buildMutationPayload())
      setPreviewSql(res?.previewSql || [])
    } finally {
      setSubmitting(false)
    }
  }

  const handleConfirmSubmit = async () => {
    if (!pendingCount || !onSubmitEdits) return
    setSubmitting(true)
    try {
      const ok = await onSubmitEdits(buildMutationPayload())
      if (ok) clearPending()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="dbs-grid-root">
      {/* Toolbar */}
      <div className="dbs-grid-bar">
        <div className="row">
          {mode === 'table' && (
            <>
              <button type="button" className={'outline small ' + (showFilterBar ? 'active-btn' : '')} onClick={() => setShowFilterBar(!showFilterBar)}>
                <Filter size={13} /> 筛选{filters.length || customWhere ? ` (${filters.length + (customWhere ? 1 : 0)})` : ''}
              </button>
              <button type="button" className="outline small" disabled={loading} onClick={onRefresh}>
                {loading ? <Busy /> : <RefreshCw size={13} />} 刷新
              </button>
              {canEdit && (
                <button type="button" className="outline small" onClick={addNewRow}>
                  <Plus size={13} /> 新增行
                </button>
              )}
              {!readOnly && !isView && onOpenImport && (
                <button type="button" className="outline small" onClick={onOpenImport}>
                  <Upload size={13} /> 导入
                </button>
              )}
              {mode === 'table' && !canEdit && (
                <span className="meta">
                  {readOnly ? '只读连接' : isView ? '视图只读' : '无主键表（仅浏览）'}
                </span>
              )}
            </>
          )}
          {pendingCount > 0 && (
            <div className="dbs-pending-pill">
              <span>
                待提交：{pendingInserts.length ? `+${pendingInserts.length}增 ` : ''}
                {Object.keys(pendingUpdates).length ? `~${Object.keys(pendingUpdates).length}改 ` : ''}
                {Object.keys(pendingDeletes).length ? `-${Object.keys(pendingDeletes).length}删` : ''}
              </span>
              <button type="button" className="primary small" disabled={submitting} onClick={handleOpenPreview}>
                <Save size={13} /> 预览 SQL & 提交
              </button>
              <button type="button" className="outline small" disabled={submitting} onClick={clearPending}>
                <RotateCcw size={13} /> 撤销
              </button>
            </div>
          )}
        </div>

        <div className="row">
          {mode === 'table' && (
            <div className="dbs-pager">
              <button type="button" className="outline small" disabled={page <= 1 || loading} onClick={() => onPageChange?.(page - 1, pageSize)}>
                <ChevronLeft size={14} />
              </button>
              <span className="meta mono">第 {page} 页</span>
              <button type="button" className="outline small" disabled={!hasNextPage || loading} onClick={() => onPageChange?.(page + 1, pageSize)}>
                <ChevronRight size={14} />
              </button>
              <select
                className="dbs-mini-select"
                value={pageSize}
                aria-label="每页行数"
                onChange={(e) => onPageChange?.(1, Number(e.target.value))}
              >
                <option value={50}>50 行</option>
                <option value={100}>100 行</option>
                <option value={200}>200 行</option>
              </select>
              {exactTotal != null ? (
                <span className="meta">共 {exactTotal.toLocaleString()} 行</span>
              ) : (
                <button type="button" className="link tiny" onClick={onCountExact} title="执行精确 COUNT(*)">
                  {estimatedTotal != null ? `约 ${estimatedTotal.toLocaleString()} 行 · 精确统计` : '统计总行数'}
                </button>
              )}
            </div>
          )}

          {onExport && (
            <div className="dbs-dropdown-wrap">
              <button type="button" className="outline small" onClick={() => setShowExportMenu(!showExportMenu)}>
                <Download size={13} /> 导出
              </button>
              {showExportMenu && (
                <div className="dbs-dropdown-menu" onMouseLeave={() => setShowExportMenu(false)}>
                  {['csv', 'json', 'sql', 'markdown'].map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => {
                        setShowExportMenu(false)
                        onExport(fmt)
                      }}
                    >
                      导出 {fmt.toUpperCase()}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Filter Builder Bar */}
      {mode === 'table' && showFilterBar && (
        <div className="dbs-filter-panel">
          {draftFilters.map((f, idx) => {
            const opMeta = FILTER_OPERATORS.find((o) => o.id === f.op)
            return (
              <div key={idx} className="dbs-filter-row">
                <select
                  value={f.column}
                  onChange={(e) => setDraftFilters((prev) => prev.map((x, i) => (i === idx ? { ...x, column: e.target.value } : x)))}
                >
                  {columns.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <select
                  value={f.op}
                  onChange={(e) => setDraftFilters((prev) => prev.map((x, i) => (i === idx ? { ...x, op: e.target.value } : x)))}
                >
                  {FILTER_OPERATORS.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {!opMeta?.unary && (
                  <input
                    value={f.value ?? ''}
                    placeholder={f.op === 'IN' ? '逗号分隔：a, b, c' : '筛选值'}
                    onChange={(e) => setDraftFilters((prev) => prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)))}
                  />
                )}
                <button
                  type="button"
                  className="outline small"
                  onClick={() => setDraftFilters((prev) => prev.filter((_, i) => i !== idx))}
                >
                  ×
                </button>
              </div>
            )
          })}
          <div className="dbs-filter-foot">
            <button
              type="button"
              className="outline small"
              onClick={() => setDraftFilters((prev) => [...prev, { column: columns[0]?.name || '', op: '=', value: '' }])}
            >
              <Plus size={13} /> 添加条件
            </button>
            <input
              className="dbs-where-input mono"
              value={draftWhere}
              onChange={(e) => setDraftWhere(e.target.value)}
              placeholder="可选高级 WHERE 条件（不含分号/注释），如 status = 'active' AND priority = 'high'"
            />
            <button
              type="button"
              className="primary small"
              onClick={() => onApplyFilters?.(draftFilters, draftWhere)}
            >
              应用筛选
            </button>
            {(draftFilters.length > 0 || draftWhere) && (
              <button
                type="button"
                className="outline small"
                onClick={() => {
                  setDraftFilters([])
                  setDraftWhere('')
                  onApplyFilters?.([], '')
                }}
              >
                清空
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Scrollable Table */}
      <div className="dbs-table-wrap">
        {!columns.length ? (
          <div className="dbs-empty-pane">
            <p>{loading ? '正在加载数据…' : '暂无可显示的列结果'}</p>
          </div>
        ) : (
          <table className="dbs-data-table">
            <thead>
              <tr>
                <th className="dbs-rn-col">#</th>
                {canEdit && <th className="dbs-act-col" title="行操作" />}
                {columns.map((col, cIdx) => {
                  const isSorted = sort?.column === col.name
                  return (
                    <th key={`${col.name}-${cIdx}`} title={`${col.name} (${col.dataType || 'unknown'}) · 点击按列统计/排序`}>
                      <div className="dbs-th-inner">
                        <button
                          type="button"
                          className="dbs-th-btn"
                          onClick={() => {
                            if (mode === 'table' && onChangeSort) {
                              const nextDir = isSorted && sort.dir === 'asc' ? 'desc' : 'asc'
                              onChangeSort({ column: col.name, dir: nextDir })
                            } else {
                              selectWholeColumn(cIdx)
                            }
                          }}
                        >
                          {col.isPrimaryKey && <KeyRound size={11} className="dbs-pk-icon" />}
                          <span>{col.name}</span>
                          {col.dataType && <small>{col.dataType}</small>}
                          {isSorted && (sort.dir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
                        </button>
                      </div>
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              {/* Staged Inserted Rows */}
              {pendingInserts.map((ins, insIdx) => (
                <tr key={ins.tempId} className="dbs-row-inserted">
                  <td className="dbs-rn-col">+</td>
                  {canEdit && (
                    <td className="dbs-act-col">
                      <button
                        type="button"
                        className="dbs-cell-icon-btn"
                        title="移除未提交新行"
                        onClick={() => setPendingInserts((prev) => prev.filter((_, i) => i !== insIdx))}
                      >
                        <Trash2 size={12} />
                      </button>
                    </td>
                  )}
                  {columns.map((col, cIdx) => {
                    const isEditing = editingCell?.isInsert && editingCell.insertIdx === insIdx && editingCell.colName === col.name
                    const hasVal = col.name in ins.values
                    const val = hasVal ? ins.values[col.name] : undefined
                    return (
                      <td
                        key={`${col.name}-${cIdx}`}
                        onClick={() => {
                          if (!isEditing) {
                            setEditingCell({
                              isInsert: true,
                              insertIdx: insIdx,
                              colName: col.name,
                              value: val == null ? '' : String(val),
                              isNull: val === null,
                            })
                          }
                        }}
                      >
                        {isEditing ? (
                          <div className="dbs-inline-editor">
                            <input
                              autoFocus
                              value={editingCell.value}
                              onChange={(e) => setEditingCell((prev) => ({ ...prev, value: e.target.value, isNull: false }))}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitInlineEdit(false)
                                if (e.key === 'Escape') setEditingCell(null)
                              }}
                            />
                            <button type="button" className="dbs-null-btn" onClick={() => commitInlineEdit(true)}>
                              NULL
                            </button>
                            <button type="button" className="dbs-ok-btn" onClick={() => commitInlineEdit(false)}>
                              ✓
                            </button>
                          </div>
                        ) : !hasVal ? (
                          <span className="dbs-null-tag">DEFAULT</span>
                        ) : val === null ? (
                          <span className="dbs-null-tag">NULL</span>
                        ) : (
                          <span>{String(val)}</span>
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}

              {/* Real Rows */}
              {rows.map((row, rIdx) => {
                const pkInfo = canEdit ? pkKeyOf(row, columns, primaryKeys) : null
                const isDeleted = pkInfo && Boolean(pendingDeletes[pkInfo.key])
                const stagedMap = pkInfo ? pendingUpdates[pkInfo.key]?.changes : null
                return (
                  <tr key={rIdx} className={isDeleted ? 'dbs-row-deleted' : ''}>
                    <td className="dbs-rn-col">{(page - 1) * pageSize + rIdx + 1}</td>
                    {canEdit && (
                      <td className="dbs-act-col">
                        <button
                          type="button"
                          className="dbs-cell-icon-btn"
                          title={isDeleted ? '取消删除标记' : '标记删除此行'}
                          onClick={() => toggleDeleteRow(row)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </td>
                    )}
                    {columns.map((col, cIdx) => {
                      const isModified = stagedMap && col.name in stagedMap
                      const val = isModified ? stagedMap[col.name] : row[cIdx]
                      const isSel = selectedCells.some((s) => s.r === rIdx && s.c === cIdx)
                      const isEditing =
                        !editingCell?.isInsert &&
                        editingCell?.rowKey === pkInfo?.key &&
                        editingCell?.colName === col.name
                      const plain = formatCellPlain(val)
                      const isLongOrObj = val !== null && (typeof val === 'object' || plain.length > 60)

                      return (
                        <td
                          key={`${col.name}-${cIdx}`}
                          className={[
                            isSel ? 'dbs-cell-sel' : '',
                            isModified ? 'dbs-cell-mod' : '',
                            val === null ? 'dbs-cell-null' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          onClick={(e) => toggleSelectCell(rIdx, cIdx, val, e.metaKey || e.ctrlKey || e.shiftKey)}
                          onDoubleClick={() => startEdit(row, rIdx, col, cIdx)}
                        >
                          {isEditing ? (
                            <div className="dbs-inline-editor" onClick={(e) => e.stopPropagation()}>
                              <input
                                autoFocus
                                value={editingCell.value}
                                onChange={(e) => setEditingCell((prev) => ({ ...prev, value: e.target.value, isNull: false }))}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') commitInlineEdit(false)
                                  if (e.key === 'Escape') setEditingCell(null)
                                }}
                              />
                              <button type="button" className="dbs-null-btn" title="设为 NULL" onClick={() => commitInlineEdit(true)}>
                                NULL
                              </button>
                              <button type="button" className="dbs-ok-btn" title="确定" onClick={() => commitInlineEdit(false)}>
                                ✓
                              </button>
                            </div>
                          ) : (
                            <div className="dbs-cell-inner">
                              <span className="dbs-cell-val">
                                {val === null || val === undefined ? (
                                  <span className="dbs-null-tag">NULL</span>
                                ) : plain === '' ? (
                                  <span className="dbs-empty-str">""</span>
                                ) : (
                                  plain
                                )}
                              </span>
                              <span className="dbs-cell-actions">
                                {col.foreignKey && val !== null && onJumpForeignKey && (
                                  <button
                                    type="button"
                                    className="dbs-cell-icon-btn"
                                    title={`跳转外键 → ${col.foreignKey.toTable}.${col.foreignKey.toColumn} = ${plain}`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      onJumpForeignKey(col.foreignKey, val)
                                    }}
                                  >
                                    <ExternalLink size={11} />
                                  </button>
                                )}
                                {(isLongOrObj || isSel) && onInspectCell && (
                                  <button
                                    type="button"
                                    className="dbs-cell-icon-btn"
                                    title="查看单元格详情"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      onInspectCell({ column: col.name, dataType: col.dataType, value: val })
                                    }}
                                  >
                                    <Eye size={11} />
                                  </button>
                                )}
                              </span>
                            </div>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Bottom Status & DataGrip Aggregates Bar */}
      <div className="dbs-grid-foot">
        <div className="row">
          <span>
            {rows.length} 行{truncated ? '（已达单次上限，请用 LIMIT 或分页浏览）' : ''}
          </span>
          {durationMs != null && <span>耗时 {durationMs} ms</span>}
          {canEdit && <span className="meta">双击单元格可暂存编辑</span>}
        </div>
        {aggregates && (
          <div className="dbs-agg-bar" data-testid="aggregates-bar">
            <span>选中 {aggregates.count}</span>
            <span>非空 {aggregates.nonNull}</span>
            <span>去重 {aggregates.distinct}</span>
            {aggregates.numericCount > 0 && (
              <>
                <span>Sum {aggregates.sum}</span>
                <span>Avg {aggregates.avg}</span>
                <span>Min {aggregates.min}</span>
                <span>Max {aggregates.max}</span>
              </>
            )}
          </div>
        )}
      </div>

      {/* SQL Preview Modal before atomic commit */}
      {previewSql && (
        <Modal title="预览暂存 SQL 并单事务提交" onClose={() => setPreviewSql(null)}>
          <div className="dbs-form">
            <p className="meta">
              以下 {previewSql.length} 条变更将在单个数据库事务内以参数化方式与乐观并发校验执行（若任一行被他人修改将整批回滚）：
            </p>
            <pre className="dbs-code-block">{previewSql.join('\n')}</pre>
            <div className="dbs-modal-foot">
              <span />
              <div className="row">
                <button type="button" className="outline" onClick={() => setPreviewSql(null)}>
                  返回继续编辑
                </button>
                <button type="button" className="primary" disabled={submitting} onClick={handleConfirmSubmit}>
                  {submitting ? <Busy /> : '确认提交事务'}
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
