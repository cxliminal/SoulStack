import { formatDialect, mysql, postgresql, sqlite, transactsql } from 'sql-formatter'

// The general format() entry includes every dialect, even for engines this
// workspace cannot connect to. Keep only the dialects listed in DB_ENGINES.
const dialects = { mysql, postgresql, sqlite, tsql: transactsql }

export function formatSql(text, language) {
  return formatDialect(text, { dialect: dialects[language], tabWidth: 2, keywordCase: 'upper' })
}
