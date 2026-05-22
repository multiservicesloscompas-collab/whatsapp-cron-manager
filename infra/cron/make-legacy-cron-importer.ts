import type { DatabaseSync } from "node:sqlite";
import { failure, success, type Result } from "../../types/result.ts";
import type { AppSettingsRepository } from "./make-app-settings-repository.ts";
import type { CronJobsRepository } from "./make-cron-jobs-repository.ts";
import { readLegacyCronConfig } from "./legacy-cron-config.ts";

export interface LegacyCronImporterDeps {
  configPath: string;
  database: DatabaseSync;
  appSettingsRepository: AppSettingsRepository;
  cronJobsRepository: CronJobsRepository;
}

export const makeLegacyCronImporter = (deps: LegacyCronImporterDeps) => {
  const rollbackImport = (message: string): Result<never, string> => {
    try {
      deps.database.exec("ROLLBACK");
    } catch {
      // Ignore rollback errors so the original failure is preserved.
    }

    return failure(message);
  };

  const importIfEmpty = async (): Promise<Result<"imported" | "skipped", string>> => {
    const countResult = deps.cronJobsRepository.count();
    if (countResult.isFailure) return failure(countResult.getError());
    if (countResult.getValue() > 0) return success("skipped");

    const configResult = await readLegacyCronConfig(deps.configPath);
    if (configResult.isFailure) return failure(configResult.getError());

    const config = configResult.getValue();
    deps.database.exec("BEGIN IMMEDIATE");

    const settingsResult = deps.appSettingsRepository.update({
      defaultTargetJid: config.targetJid,
      timezone: config.timezone,
    });
    if (settingsResult.isFailure) return rollbackImport(settingsResult.getError());

    const morningResult = deps.cronJobsRepository.create({
      name: "Matutino",
      scheduleTime: config.morning.time,
      days: config.morning.days,
      enabled: config.morning.enabled,
      targetJid: config.targetJid,
      messages: [{
        contentType: "static_template",
        staticTemplate: config.morning.message,
        llmPrompt: null,
        llmModel: null,
        fallbackMessages: null,
      }],
      contentType: "static_template",
      staticTemplate: config.morning.message,
      llmPrompt: null,
      llmModel: null,
      fallbackMessages: null,
    });
    if (morningResult.isFailure) return rollbackImport(morningResult.getError());

    const nightResult = deps.cronJobsRepository.create({
      name: "Nocturno",
      scheduleTime: config.night.time,
      days: config.night.days,
      enabled: config.night.enabled,
      targetJid: config.targetJid,
      messages: [{
        contentType: "static_template",
        staticTemplate: config.night.message,
        llmPrompt: null,
        llmModel: null,
        fallbackMessages: null,
      }],
      contentType: "static_template",
      staticTemplate: config.night.message,
      llmPrompt: null,
      llmModel: null,
      fallbackMessages: null,
    });
    if (nightResult.isFailure) return rollbackImport(nightResult.getError());

    try {
      deps.database.exec("COMMIT");
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return rollbackImport(`Error al confirmar importación legacy: ${reason}`);
    }

    return success("imported");
  };

  return { importIfEmpty };
};
