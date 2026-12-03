import { api } from "../api";
import type { AiModelConfig } from "../ai";

const SUMMARY_SYSTEM = [
  "你是语音播报助手。",
  "把用户提供的执行结果概括成一句中文口语结论，不超过 40 个字。",
  "要求：抓住最核心的结果、结论或关键数据；不要寒暄；不要只写“已完成”“任务已完成”这类空话；不要复述过程；不要解释；只输出这一句话。",
].join("\n");

/**
 * 用同一模型把完整执行结果压缩成一句可播报的核心结论。
 * 失败或为空时返回空字符串，由调用方回退到原文首句。
 */
export async function summarizeForSpeech(
  text: string,
  model: AiModelConfig,
  signal?: AbortSignal,
): Promise<string> {
  const clean = text.trim();
  if (!clean) return "";
  if (signal?.aborted) throw new DOMException("已停止", "AbortError");

  const base = (model.base ?? "").replace(/\/+$/, "");
  if (!base) return "";

  // 先去掉模型自己写的【播报】行，只对详细结果做概括，避免直接复读那一句
  const detail = clean.replace(/【播报】[^\n]*/g, "").trim();
  const input = detail || clean;

  const body = JSON.stringify({
    model: model.model,
    messages: [
      { role: "system", content: SUMMARY_SYSTEM },
      { role: "user", content: input.slice(0, 4000) },
    ],
    temperature: 0.2,
    max_tokens: 80,
    stream: false,
  });

  const res = await api.llmChat(`${base}/chat/completions`, model.key.trim(), body);
  if (signal?.aborted) throw new DOMException("已停止", "AbortError");
  if (!res.ok) return "";

  try {
    const data = JSON.parse(res.body) as {
      choices?: { message?: { content?: unknown } }[];
    };
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string") return "";
    return content
      .replace(/【播报】/g, "")
      .replace(/^["'“”‘’\s]+|["'“”‘’\s]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
  } catch {
    return "";
  }
}
