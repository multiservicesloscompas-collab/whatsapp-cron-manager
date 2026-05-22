import { assertEquals } from "jsr:@std/assert";
import { makeWebServer } from "../make-web-server.ts";
import { success } from "../../../types/result.ts";
import type { AppSettings } from "../../../infra/cron/app-settings.ts";
import type { CronJob, CronJobMessage } from "../../../infra/cron/cron-job.ts";
import type { InternalContact } from "../../../infra/contacts/make-contacts-repository.ts";
import type { CronService } from "../../../infra/cron/make-cron-service.ts";
import type { ContactsRepository } from "../../../infra/contacts/make-contacts-repository.ts";

const sampleContact: InternalContact = {
  jid: "sample@s.whatsapp.net",
  name: "Sample",
  kind: "manual",
  source: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const sampleSettings: AppSettings = {
  defaultTargetJid: "saved@g.us",
  timezone: "America/Caracas",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const sampleCronJob = (overrides: Partial<CronJob> = {}): CronJob => ({
  id: "3d10262b-4afd-48e3-b4bb-77b2810e1d25",
  name: "Matutino",
  scheduleTime: "08:30",
  days: "*",
  enabled: true,
  targetJid: "saved@g.us",
  executionMode: "sequence",
  messages: [{
    contentType: "static_template",
    staticTemplate: "Hola {{date}}",
    llmPrompt: null,
    llmModel: null,
    fallbackMessages: null,
  }],
  contentType: "static_template",
  staticTemplate: "Hola {{date}}",
  llmPrompt: null,
  llmModel: null,
  fallbackMessages: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  lastTriggeredAt: null,
  ...overrides,
});

const createRuntimeState = (cronJobs: CronJob[] = [sampleCronJob()]) => ({
  settings: sampleSettings,
  cronJobs,
});

const createContactsRepository = () => ({
  list: () => success([]),
  findByJid: () => success(null),
  create: () => success(sampleContact),
  upsert: () => success(sampleContact),
  update: () => success(sampleContact),
  delete: () => success(undefined),
  deleteSystemContactsBySourceExceptJid: () => success(0),
  deleteSystemContactsBySourceExceptJids: () => success(0),
}) as ContactsRepository;

const createMessageStore = () => ({
  getConversations: () => [],
  getMessages: () => [],
  getConversation: () => null,
  getTotalUnread: () => 0,
  hasMessagesForJid: () => false,
  markRead: () => {},
  clear: () => {},
  startListening: () => {},
  stopListening: () => {},
});

const createCronScheduler = () => ({
  startAll: () => {},
  stopAll: () => {},
  reload: () => {},
  triggerCronJob: async () => success(undefined),
});

const createCronService = (runtimeState = createRuntimeState()) => {
  let state = runtimeState;

  const createMessage = (
    next: Record<string, unknown>,
  ): CronJobMessage => ({
    contentType: next.contentType === "llm_generated"
      ? "llm_generated"
      : "static_template",
    staticTemplate: typeof next.staticTemplate === "string"
      ? next.staticTemplate
      : null,
    llmPrompt: typeof next.llmPrompt === "string"
      ? next.llmPrompt
      : null,
    llmModel: typeof next.llmModel === "string"
      ? next.llmModel
      : null,
    fallbackMessages: Array.isArray(next.fallbackMessages)
      ? next.fallbackMessages as string[]
      : null,
  });

  return {
    getRuntimeState: () => success(state),
    updateSettings: (input: unknown) => {
      const next = input as { defaultTargetJid: string; timezone: string };
      state = {
        ...state,
        settings: {
          ...state.settings,
          defaultTargetJid: next.defaultTargetJid,
          timezone: next.timezone,
          updatedAt: "2026-01-02T00:00:00.000Z",
        },
      };
      return success(state);
    },
    createCronJob: (input: unknown) => {
      const next = input as Record<string, unknown>;
      const nextMessages = Array.isArray(next.messages)
        ? next.messages as CronJob["messages"]
        : [createMessage(next)];
      const firstMessage = nextMessages[0];
      state = {
        ...state,
        cronJobs: [
          ...state.cronJobs,
          sampleCronJob({
            id: "8a6a2cc6-6114-4af2-a520-d4d06bc00f4f",
            name: String(next.name || "Nuevo cron"),
            executionMode: next.executionMode === "random_single"
              ? "random_single"
              : "sequence",
            messages: nextMessages,
            contentType: firstMessage?.contentType === "llm_generated"
              ? "llm_generated"
              : "static_template",
            targetJid: String(next.targetJid || state.settings.defaultTargetJid),
            staticTemplate: firstMessage?.staticTemplate ?? null,
            llmPrompt: firstMessage?.llmPrompt ?? null,
            llmModel: firstMessage?.llmModel ?? null,
            fallbackMessages: firstMessage?.fallbackMessages ?? null,
          }),
        ],
      };
      return success(state);
    },
    updateCronJob: (_id: string, _input: unknown) => success(state),
    deleteCronJob: (id: string) => {
      state = {
        ...state,
        cronJobs: state.cronJobs.filter((cronJob) => cronJob.id !== id),
      };
      return success(state);
    },
    markTriggered: () => success(undefined),
  } as CronService;
};

const requireHandler = (
  handler: ((req: Request) => Promise<Response>) | null,
) => {
  if (!handler) throw new Error("Request handler not captured");
  return handler as unknown as (req: Request) => Promise<Response>;
};

Deno.test("makeWebServer status route includes own jid and cron metadata", async () => {
  let handler: ((req: Request) => Promise<Response>) | null = null;
  const originalServe = Deno.serve;

  Deno.serve = ((
    _options: Deno.ServeTcpOptions | Deno.ServeUnixOptions,
    nextHandler: (req: Request) => Promise<Response>,
  ) => {
    handler = nextHandler;
    return { finished: Promise.resolve(undefined), shutdown: () => Promise.resolve() } as Deno.HttpServer<Deno.NetAddr>;
  }) as typeof Deno.serve;

  try {
    const server = makeWebServer({
      port: 3000,
      cronService: createCronService(),
      cronScheduler: createCronScheduler(),
      messageStore: createMessageStore(),
      contactsRepository: createContactsRepository(),
      sendMessageToJid: async () => success(undefined),
      getConnectionStatus: () => "open",
      getSessionState: () => ({
        connectionStatus: "open",
        phase: "connected",
        requiresUserAction: false,
        canAutoReconnect: false,
        reconnectAttempt: 0,
        nextReconnectDelayMs: null,
        qr: null,
        qrDataUrl: null,
        qrGeneratedAt: null,
        lastDisconnectCode: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      getTargetJid: () => "saved@g.us",
      getOwnJid: () => "584129833320@s.whatsapp.net",
      htmlPath: "app/web/web-ui.html",
    });

    await server.start();
    const capturedHandler = requireHandler(handler);

    const response = await capturedHandler(new Request("http://localhost/api/status"));
    const payload = await response.json();

    assertEquals(payload?.ok, true);
    assertEquals(payload?.ownJid, "584129833320@s.whatsapp.net");
    assertEquals(payload?.defaultTargetJid, "saved@g.us");
    assertEquals(payload?.cronCount, 1);
    assertEquals(payload?.session?.phase, "connected");
  } finally {
    Deno.serve = originalServe;
  }
});

Deno.test("makeWebServer runtime route returns sqlite-backed cron state", async () => {
  let handler: ((req: Request) => Promise<Response>) | null = null;
  const originalServe = Deno.serve;

  Deno.serve = ((
    _options: Deno.ServeTcpOptions | Deno.ServeUnixOptions,
    nextHandler: (req: Request) => Promise<Response>,
  ) => {
    handler = nextHandler;
    return { finished: Promise.resolve(undefined), shutdown: () => Promise.resolve() } as Deno.HttpServer<Deno.NetAddr>;
  }) as typeof Deno.serve;

  try {
    const server = makeWebServer({
      port: 3000,
      cronService: createCronService(createRuntimeState([
        sampleCronJob(),
        sampleCronJob({
          id: "6685694e-2f51-4540-a66d-1404659b0b29",
          name: "Gemini cierre",
          messages: [{
            contentType: "llm_generated",
            llmPrompt: "Escribe un resumen",
            llmModel: "gemini-2.5-flash",
            staticTemplate: null,
            fallbackMessages: ["Equipo, hubo un error"],
          }],
          contentType: "llm_generated",
          llmPrompt: "Escribe un resumen",
          llmModel: "gemini-2.5-flash",
          staticTemplate: null,
          fallbackMessages: ["Equipo, hubo un error"],
        }),
      ])),
      cronScheduler: createCronScheduler(),
      messageStore: createMessageStore(),
      contactsRepository: createContactsRepository(),
      sendMessageToJid: async () => success(undefined),
      getConnectionStatus: () => "open",
      getSessionState: () => ({
        connectionStatus: "open",
        phase: "connected",
        requiresUserAction: false,
        canAutoReconnect: false,
        reconnectAttempt: 0,
        nextReconnectDelayMs: null,
        qr: null,
        qrDataUrl: null,
        qrGeneratedAt: null,
        lastDisconnectCode: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      getTargetJid: () => "saved@g.us",
      getOwnJid: () => "584129833320@s.whatsapp.net",
      htmlPath: "app/web/web-ui.html",
    });

    await server.start();
    const capturedHandler = requireHandler(handler);

    const response = await capturedHandler(new Request("http://localhost/api/runtime"));
    const payload = await response.json();

    assertEquals(payload?.ok, true);
    assertEquals(payload?.cronJobs?.length, 2);
    assertEquals(payload?.cronJobs?.[0]?.messages?.length, 1);
    assertEquals(payload?.cronJobs?.[1]?.contentType, "llm_generated");
    assertEquals(payload?.cronJobs?.[1]?.messages?.[0]?.contentType, "llm_generated");
    assertEquals(payload?.cronJobs?.[1]?.fallbackMessages?.length, 1);
    assertEquals(payload?.cronJobs?.[1]?.executionMode, "sequence");
  } finally {
    Deno.serve = originalServe;
  }
});

Deno.test("makeWebServer can create a cron via API", async () => {
  let handler: ((req: Request) => Promise<Response>) | null = null;
  const originalServe = Deno.serve;

  Deno.serve = ((
    _options: Deno.ServeTcpOptions | Deno.ServeUnixOptions,
    nextHandler: (req: Request) => Promise<Response>,
  ) => {
    handler = nextHandler;
    return { finished: Promise.resolve(undefined), shutdown: () => Promise.resolve() } as Deno.HttpServer<Deno.NetAddr>;
  }) as typeof Deno.serve;

  try {
    const server = makeWebServer({
      port: 3000,
      cronService: createCronService(),
      cronScheduler: createCronScheduler(),
      messageStore: createMessageStore(),
      contactsRepository: createContactsRepository(),
      sendMessageToJid: async () => success(undefined),
      getConnectionStatus: () => "open",
      getSessionState: () => ({
        connectionStatus: "open",
        phase: "connected",
        requiresUserAction: false,
        canAutoReconnect: false,
        reconnectAttempt: 0,
        nextReconnectDelayMs: null,
        qr: null,
        qrDataUrl: null,
        qrGeneratedAt: null,
        lastDisconnectCode: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      getTargetJid: () => "saved@g.us",
      getOwnJid: () => "584129833320@s.whatsapp.net",
      htmlPath: "app/web/web-ui.html",
    });

    await server.start();
    const capturedHandler = requireHandler(handler);

    const response = await capturedHandler(new Request("http://localhost/api/crons", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cronJob: {
          name: "Cierre Gemini",
          scheduleTime: "19:30",
          days: "1-6",
          enabled: true,
          targetJid: "saved@g.us",
          executionMode: "random_single",
          messages: [{
            contentType: "static_template",
            staticTemplate: "Primer mensaje",
            llmPrompt: null,
            llmModel: null,
            fallbackMessages: null,
          }, {
            contentType: "llm_generated",
            llmPrompt: "Escribe un resumen corto del día",
            llmModel: "gemini-2.5-flash",
            staticTemplate: null,
            fallbackMessages: ["Hubo un error, pero seguimos atentos."],
          }],
        },
      }),
    }));

    const payload = await response.json();
    assertEquals(payload?.ok, true);
    assertEquals(payload?.cronJobs?.length, 2);
    assertEquals(payload?.cronJobs?.[1]?.messages?.length, 2);
    assertEquals(payload?.cronJobs?.[1]?.executionMode, "random_single");
    assertEquals(
      payload?.cronJobs?.[1]?.messages?.[1]?.fallbackMessages?.[0],
      "Hubo un error, pero seguimos atentos.",
    );
  } finally {
    Deno.serve = originalServe;
  }
});

Deno.test("makeWebServer accepts legacy cron payload shape and returns hydrated messages", async () => {
  let handler: ((req: Request) => Promise<Response>) | null = null;
  const originalServe = Deno.serve;

  Deno.serve = ((
    _options: Deno.ServeTcpOptions | Deno.ServeUnixOptions,
    nextHandler: (req: Request) => Promise<Response>,
  ) => {
    handler = nextHandler;
    return { finished: Promise.resolve(undefined), shutdown: () => Promise.resolve() } as Deno.HttpServer<Deno.NetAddr>;
  }) as typeof Deno.serve;

  try {
    const server = makeWebServer({
      port: 3000,
      cronService: createCronService(),
      cronScheduler: createCronScheduler(),
      messageStore: createMessageStore(),
      contactsRepository: createContactsRepository(),
      sendMessageToJid: async () => success(undefined),
      getConnectionStatus: () => "open",
      getSessionState: () => ({
        connectionStatus: "open",
        phase: "connected",
        requiresUserAction: false,
        canAutoReconnect: false,
        reconnectAttempt: 0,
        nextReconnectDelayMs: null,
        qr: null,
        qrDataUrl: null,
        qrGeneratedAt: null,
        lastDisconnectCode: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      getTargetJid: () => "saved@g.us",
      getOwnJid: () => "584129833320@s.whatsapp.net",
      htmlPath: "app/web/web-ui.html",
    });

    await server.start();
    const capturedHandler = requireHandler(handler);

    const response = await capturedHandler(new Request("http://localhost/api/crons", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Cron legacy",
        scheduleTime: "19:30",
        days: "1-6",
        enabled: true,
        targetJid: "saved@g.us",
        contentType: "static_template",
        staticTemplate: "Solo un mensaje legado",
      }),
    }));

    const payload = await response.json();
    assertEquals(payload?.ok, true);
    assertEquals(payload?.cronJobs?.[1]?.messages?.length, 1);
    assertEquals(payload?.cronJobs?.[1]?.messages?.[0]?.staticTemplate, "Solo un mensaje legado");
    assertEquals(payload?.cronJobs?.[1]?.executionMode, "sequence");
  } finally {
    Deno.serve = originalServe;
  }
});

Deno.test("makeWebServer chats route merges internal contacts without messages", async () => {
  let handler: ((req: Request) => Promise<Response>) | null = null;
  const originalServe = Deno.serve;

  Deno.serve = ((
    _options: Deno.ServeTcpOptions | Deno.ServeUnixOptions,
    nextHandler: (req: Request) => Promise<Response>,
  ) => {
    handler = nextHandler;
    return { finished: Promise.resolve(undefined), shutdown: () => Promise.resolve() } as Deno.HttpServer<Deno.NetAddr>;
  }) as typeof Deno.serve;

  try {
    const server = makeWebServer({
      port: 3000,
      cronService: createCronService(),
      cronScheduler: createCronScheduler(),
      messageStore: {
        getConversations: () => [{
          jid: "584129833320@s.whatsapp.net",
          name: "Desconocido",
          lastMessage: "Hola",
          lastActivity: 100,
          unread: 1,
        }],
        getMessages: () => [],
        getConversation: () => null,
        getTotalUnread: () => 1,
        hasMessagesForJid: (jid: string) => jid === "584129833320@s.whatsapp.net",
        markRead: () => {},
        clear: () => {},
        startListening: () => {},
        stopListening: () => {},
      },
      contactsRepository: {
        list: () => success([
          {
            jid: "120363394083049638@g.us",
            name: "Los Compas",
            kind: "system",
            source: "detected-group",
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ]),
        findByJid: () => success(null),
        create: () => success(sampleContact),
        upsert: () => success(sampleContact),
        update: () => success(sampleContact),
        delete: () => success(undefined),
        deleteSystemContactsBySourceExceptJid: () => success(0),
        deleteSystemContactsBySourceExceptJids: () => success(0),
      } as ContactsRepository,
      sendMessageToJid: async () => success(undefined),
      getConnectionStatus: () => "open",
      getSessionState: () => ({
        connectionStatus: "open",
        phase: "connected",
        requiresUserAction: false,
        canAutoReconnect: false,
        reconnectAttempt: 0,
        nextReconnectDelayMs: null,
        qr: null,
        qrDataUrl: null,
        qrGeneratedAt: null,
        lastDisconnectCode: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
      getTargetJid: () => "120363394083049638@g.us",
      getOwnJid: () => "584129833320@s.whatsapp.net",
      htmlPath: "app/web/web-ui.html",
    });

    await server.start();
    const capturedHandler = requireHandler(handler);

    const response = await capturedHandler(new Request("http://localhost/api/chats"));
    const payload = await response.json();

    assertEquals(payload?.ok, true);
    assertEquals(payload?.conversations?.length, 2);
    assertEquals(payload?.conversations?.[1]?.jid, "120363394083049638@g.us");
    assertEquals(payload?.conversations?.[1]?.isInternal, true);
    assertEquals(payload?.conversations?.[1]?.hasMessages, false);
  } finally {
    Deno.serve = originalServe;
  }
});
