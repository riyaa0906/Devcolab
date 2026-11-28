import { z } from "zod";

export const id = z.uuid();
export const version = z.number().int().min(1).max(2147483647);
export const queryVersion = z
  .string()
  .regex(/^\d{1,10}$/)
  .transform(Number)
  .pipe(version);
export const pagination = z.object({
  offset: z
    .string()
    .regex(/^\d{1,5}$/)
    .transform(Number)
    .pipe(z.number().max(10000))
    .default(0),
  limit: z
    .string()
    .regex(/^\d{1,3}$/)
    .transform(Number)
    .pipe(z.number().min(1).max(100))
    .default(25),
});
export type PageInput = z.output<typeof pagination>;
export const paged = pagination.strict();
export const sessionQuery = pagination
  .extend({
    status: z.enum(["ACTIVE", "CLOSED", "ARCHIVED"]).optional(),
    search: z.string().trim().min(1).max(100).optional(),
    sort: z.enum(["recent", "oldest", "title"]).default("recent"),
  })
  .strict();
const sessionFields = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((value) => !value.includes(String.fromCharCode(0))),
  description: z
    .string()
    .trim()
    .max(2000)
    .refine((value) => !value.includes(String.fromCharCode(0)))
    .nullable()
    .optional(),
});
export const createSession = sessionFields.strict();
export const editSession = sessionFields
  .partial()
  .strict()
  .refine((data) => Object.keys(data).length > 0);

const role = z.enum(["REVIEWER", "VIEWER"]);
export const memberRole = z.object({ role }).strict();
export const addMember = memberRole
  .extend({ email: z.string().trim().toLowerCase().max(254).pipe(z.email()) })
  .strict();

export const filePath = z
  .string()
  .min(1)
  .max(240)
  .refine((value) =>
    value
      .split("/")
      .every(
        (segment) =>
          /^[a-zA-Z0-9_.-]+$/.test(segment) &&
          segment !== "." &&
          segment !== ".." &&
          !segment.endsWith(".") &&
          !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment),
      ),
  );
export const languages = [
  "plaintext",
  "typescript",
  "javascript",
  "jsx",
  "tsx",
  "python",
  "json",
  "markdown",
  "html",
  "css",
  "sql",
  "bash",
  "yaml",
  "go",
  "rust",
  "java",
  "c",
  "cpp",
  "csharp",
  "ruby",
  "php",
  "xml",
  "toml",
] as const;
const fileFields = z.object({
  path: filePath,
  language: z.enum(languages),
  source: z
    .string()
    .refine((value) => !value.includes("\0"))
    .transform((value) => value.replace(/\r\n?/g, "\n")),
});
export const createFile = fileFields.strict();
export const editFile = fileFields
  .partial()
  .extend({ expectedRevision: version })
  .strict()
  .refine(
    ({ path, language, source }) =>
      path !== undefined || language !== undefined || source !== undefined,
  );
export const removeFile = z.object({ expectedRevision: version }).strict();

const commentContent = z
  .string()
  .trim()
  .min(1)
  .max(4000)
  .refine((value) => !value.includes("\0"));
export const createComment = z
  .object({
    version,
    startLine: version,
    endLine: version.optional(),
    content: commentContent,
  })
  .strict();
export const editComment = z
  .object({
    content: commentContent.optional(),
    resolved: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0);
export const commentsQuery = pagination
  .extend({
    version: queryVersion.optional(),
    resolved: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .optional(),
  })
  .strict();
export const severities = [
  "CRITICAL",
  "HIGH",
  "MEDIUM",
  "LOW",
  "INFO",
] as const;
export const agents = [
  "BUG_DETECTION",
  "SECURITY_ANALYSIS",
  "CODE_QUALITY",
  "TEST_GENERATION",
] as const;
export const findingQuery = pagination
  .extend({
    severity: z.enum(severities).optional(),
    agent: z.enum(agents).optional(),
    fileId: id.optional(),
  })
  .strict();

export function validLines(source: string, start: number, end: number) {
  return start >= 1 && end >= start && end <= source.split("\n").length;
}
