export type FieldKind = "text" | "password" | "textarea" | "select" | "date" | "number";

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  options?: string[];
  optionLabels?: Record<string, string>;
  placeholder?: string;
}

export interface VaultTypeDef {
  key: string;
  label: string;
  icon: string;
  fields: FieldDef[];
  expiryLabel?: string;
}

export const VAULT_TYPES: VaultTypeDef[] = [
  {
    key: "account",
    label: "账号密码",
    icon: "user",
    fields: [
      { key: "username", label: "用户名", kind: "text" },
      { key: "password", label: "密码", kind: "password" },
      { key: "url", label: "网址", kind: "text" },
    ],
  },
  {
    key: "apikey",
    label: "API Key",
    icon: "key",
    expiryLabel: "失效日期",
    fields: [
      { key: "platform", label: "平台", kind: "text" },
      { key: "secret", label: "密钥", kind: "password" },
      { key: "env", label: "环境", kind: "select", options: ["测试", "生产"] },
      { key: "scope", label: "权限说明", kind: "text" },
      { key: "created", label: "创建日期", kind: "date" },
    ],
  },
  {
    key: "idcard",
    label: "证件",
    icon: "id",
    expiryLabel: "有效期至",
    fields: [
      { key: "doc_type", label: "证件类型", kind: "select", options: ["身份证", "护照", "驾照"] },
      { key: "number", label: "号码", kind: "password" },
      { key: "issuer", label: "签发机关", kind: "text" },
      { key: "issued", label: "签发日期", kind: "date" },
    ],
  },
  {
    key: "bankcard",
    label: "银行卡",
    icon: "card",
    expiryLabel: "有效期",
    fields: [
      { key: "number", label: "卡号", kind: "password" },
      { key: "holder", label: "持卡人", kind: "text" },
      { key: "bank", label: "银行", kind: "text" },
      { key: "valid", label: "有效期", kind: "text", placeholder: "MM/YY" },
      { key: "cvv", label: "安全码", kind: "password" },
    ],
  },
  {
    key: "policy",
    label: "保单",
    icon: "shield",
    expiryLabel: "保障到期日",
    fields: [
      { key: "company", label: "保险公司", kind: "text" },
      { key: "policy_no", label: "保单号", kind: "text" },
      { key: "kind", label: "险种", kind: "text" },
      { key: "coverage", label: "保额", kind: "text" },
      { key: "premium", label: "保费", kind: "text" },
      { key: "pay_day", label: "缴费日", kind: "text" },
    ],
  },
  {
    key: "server",
    label: "服务器",
    icon: "server",
    expiryLabel: "到期日",
    fields: [
      { key: "host", label: "主机", kind: "text" },
      { key: "port", label: "端口", kind: "text" },
      { key: "user", label: "登录用户", kind: "text" },
      { key: "secret", label: "登录密码或密钥", kind: "password" },
      { key: "purpose", label: "用途", kind: "text" },
    ],
  },
  {
    key: "domain",
    label: "域名证书",
    icon: "globe",
    expiryLabel: "到期日",
    fields: [
      { key: "domain", label: "域名", kind: "text" },
      { key: "registrar", label: "注册商", kind: "text" },
      { key: "dns", label: "DNS 服务商", kind: "text" },
      { key: "price", label: "续费价格", kind: "text" },
    ],
  },
  {
    key: "subscription",
    label: "订阅",
    icon: "repeat",
    expiryLabel: "下次扣费日",
    fields: [
      { key: "account", label: "账号", kind: "text" },
      { key: "amount", label: "金额", kind: "number" },
      {
        key: "currency",
        label: "币种",
        kind: "select",
        options: ["CNY", "USD", "HKD", "EUR", "JPY"],
      },
      {
        key: "cycle",
        label: "周期",
        kind: "select",
        options: ["monthly", "quarterly", "yearly", "custom"],
        optionLabels: { monthly: "每月", quarterly: "每季", yearly: "每年", custom: "自定义天数" },
      },
      { key: "cycle_days", label: "自定义天数", kind: "number", placeholder: "1–3650" },
      { key: "next_charge", label: "下次扣费日", kind: "date" },
      {
        key: "auto_renew",
        label: "自动续费",
        kind: "select",
        options: ["true", "false"],
        optionLabels: { true: "开", false: "关" },
      },
      { key: "cancel_info", label: "取消方式", kind: "textarea" },
    ],
  },
  {
    key: "custom",
    label: "自定义",
    icon: "box",
    expiryLabel: "到期日（可选）",
    fields: [],
  },
];

export function typeDef(key: string): VaultTypeDef | undefined {
  return VAULT_TYPES.find((t) => t.key === key);
}

export function typeLabel(key: string): string {
  return typeDef(key)?.label ?? "自定义";
}

export const VAULT_STATUS_LABEL: Record<string, string> = {
  normal: "正常",
  pending: "待确认",
  expired: "已到期",
  cancelled: "已取消",
  paused: "已暂停",
};

export function fieldOf(item: { fields?: { key: string; value: string }[] } | null, key: string): string {
  return item?.fields?.find((f) => f.key === key)?.value ?? "";
}

export function cycleLabel(cycle: string, days: string): string {
  switch (cycle) {
    case "monthly":
      return "每月";
    case "quarterly":
      return "每季";
    case "yearly":
      return "每年";
    case "custom":
      return `每 ${days || "?"} 天`;
    default:
      return cycle || "—";
  }
}
