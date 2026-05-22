import type { DatabaseSync } from "node:sqlite";
import { failure, success, type Result } from "../../types/result.ts";
import type { AppSettings, AppSettingsInput } from "./app-settings.ts";

export interface AppSettingsRepositoryDeps {
  database: DatabaseSync;
}

interface AppSettingsRow {
  default_target_jid: string;
  timezone: string;
  created_at: string;
  updated_at: string;
}

const toSettings = (row: AppSettingsRow): AppSettings => ({
  defaultTargetJid: row.default_target_jid,
  timezone: row.timezone,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const makeAppSettingsRepository = (
  deps: AppSettingsRepositoryDeps,
) => {
  const getQuery = deps.database.prepare(`
    SELECT default_target_jid, timezone, created_at, updated_at
    FROM app_settings
    WHERE singleton_key = 'default'
  `);

  const updateQuery = deps.database.prepare(`
    UPDATE app_settings
    SET default_target_jid = ?, timezone = ?, updated_at = ?
    WHERE singleton_key = 'default'
  `);

  const get = (): Result<AppSettings, string> => {
    try {
      const row = getQuery.get() as AppSettingsRow | undefined;
      if (!row) return failure("No se encontró la configuración global");
      return success(toSettings(row));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al leer configuración global: ${reason}`);
    }
  };

  const update = (
    input: AppSettingsInput,
  ): Result<AppSettings, string> => {
    try {
      const currentResult = get();
      if (currentResult.isFailure) return failure(currentResult.getError());

      updateQuery.run(
        input.defaultTargetJid,
        input.timezone,
        new Date().toISOString(),
      );

      return get();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return failure(`Error al guardar configuración global: ${reason}`);
    }
  };

  return { get, update };
};

export type AppSettingsRepository = ReturnType<typeof makeAppSettingsRepository>;
