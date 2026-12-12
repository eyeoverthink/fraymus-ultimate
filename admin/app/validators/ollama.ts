import vine from '@vinejs/vine'

export const chatSchema = vine.compile(
  vine.object({
    model: vine.string().trim().minLength(1),
    messages: vine.array(
      vine.object({
        role: vine.enum(['system', 'user', 'assistant'] as const),
        // Fraymus Ultimate (stage 3): the body parser turns "" into null (convertEmptyStringsToNull), so an assistant
        // turn with no visible text (an answer cut off while still thinking) made the whole history fail with 422
        // and "Continue" could never work. An empty (null) content is an empty string.
        content: vine
          .string()
          .nullable()
          .transform((v) => v ?? ''),
      })
    ),
    stream: vine.boolean().optional(),
    sessionId: vine.number().positive().optional(),
    // Effective per-request thinking preference (per-model override or global default),
    // resolved client-side. Omitted -> server falls back to the ai.autoThinking KV default.
    think: vine.boolean().optional(),
  })
)

export const unloadChatModelsSchema = vine.compile(
  vine.object({
    targetModel: vine.string().trim().minLength(1).nullable().optional(),
  })
)

export const getAvailableModelsSchema = vine.compile(
  vine.object({
    sort: vine.enum(['pulls', 'name'] as const).optional(),
    recommendedOnly: vine.boolean().optional(),
    query: vine.string().trim().optional(),
    limit: vine.number().positive().optional(),
    force: vine.boolean().optional(),
  })
)
