import { assertEquals } from "@std/assert";
import { failure } from "../../../types/result.ts";
import { makeSqliteDb } from "../../sqlite/make-sqlite-db.ts";
import { makeAppSettingsRepository } from "../make-app-settings-repository.ts";
import { makeCronJobsRepository } from "../make-cron-jobs-repository.ts";
import { makeLegacyCronImporter } from "../make-legacy-cron-importer.ts";

const legacyConfigPath = new URL("../../../config/cron-config.json", import.meta.url)
  .pathname;

const createEnvironment = async () => {
  const dbResult = await makeSqliteDb({ databasePath: ":memory:" });
  if (dbResult.isFailure) throw new Error(dbResult.getError());

  const sqlite = dbResult.getValue();
  return {
    sqlite,
    appSettingsRepository: makeAppSettingsRepository({ database: sqlite.database }),
    cronJobsRepository: makeCronJobsRepository({ database: sqlite.database }),
  };
};

Deno.test("makeLegacyCronImporter imports legacy config only when cron table is empty", async () => {
  const env = await createEnvironment();
  try {
    const importer = makeLegacyCronImporter({
      configPath: legacyConfigPath,
      database: env.sqlite.database,
      appSettingsRepository: env.appSettingsRepository,
      cronJobsRepository: env.cronJobsRepository,
    });

    const firstImport = await importer.importIfEmpty();
    assertEquals(firstImport.isFailure, false);
    assertEquals(firstImport.getValue(), "imported");

    const secondImport = await importer.importIfEmpty();
    assertEquals(secondImport.isFailure, false);
    assertEquals(secondImport.getValue(), "skipped");

    const settingsResult = env.appSettingsRepository.get();
    assertEquals(settingsResult.isFailure, false);
    assertEquals(
      settingsResult.getValue().defaultTargetJid,
      "120363394083049638@g.us",
    );

    const cronJobsResult = env.cronJobsRepository.list();
    assertEquals(cronJobsResult.isFailure, false);
    assertEquals(cronJobsResult.getValue().length, 2);
    assertEquals(cronJobsResult.getValue()[0]?.messages, [{
      contentType: "static_template",
      staticTemplate: "{{street_washers}}",
      llmPrompt: null,
      llmModel: null,
      fallbackMessages: null,
    }]);
    assertEquals(cronJobsResult.getValue()[1]?.messages, [{
      contentType: "static_template",
      staticTemplate: "🌙 Buenas equipo, cerramos el día.\n\nPor favor, recordemos:\n✅ Desconectar la lámpara del agua\n✅ Dejar el local limpio y ordenado\n✅ Limpiar la mesa de trabajo y la cocina\n\n¡Gracias por el esfuerzo de hoy! 🙌",
      llmPrompt: null,
      llmModel: null,
      fallbackMessages: null,
    }]);
  } finally {
    env.sqlite.close();
  }
});

Deno.test("makeLegacyCronImporter rolls back partial imports on failure", async () => {
  const env = await createEnvironment();
  let createCalls = 0;

  try {
    const importer = makeLegacyCronImporter({
      configPath: legacyConfigPath,
      database: env.sqlite.database,
      appSettingsRepository: env.appSettingsRepository,
      cronJobsRepository: {
        ...env.cronJobsRepository,
        create: (input) => {
          createCalls += 1;
          if (createCalls === 2) {
            return failure("falló el segundo insert");
          }

          return env.cronJobsRepository.create(input);
        },
      },
    });

    const importResult = await importer.importIfEmpty();
    assertEquals(importResult.isFailure, true);
    assertEquals(importResult.getError(), "falló el segundo insert");

    const countResult = env.cronJobsRepository.count();
    assertEquals(countResult.isFailure, false);
    assertEquals(countResult.getValue(), 0);

    const settingsResult = env.appSettingsRepository.get();
    assertEquals(settingsResult.isFailure, false);
    assertEquals(settingsResult.getValue().defaultTargetJid, "");
    assertEquals(settingsResult.getValue().timezone, "America/Caracas");
  } finally {
    env.sqlite.close();
  }
});
