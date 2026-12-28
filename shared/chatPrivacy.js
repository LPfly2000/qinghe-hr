// The composer and server use identical checks so a rejected question does
// not reach a business query or the persisted transcript. Not a full DLP tool.
export function isSensitive(v) {
  const plain = v.normalize('NFKC')
  const digits = plain
    .replace(/(\d{4}-\d\d-\d\d)\s*[-–—]\s*(\d{4}-\d\d-\d\d)/g, '$1至$2')
    .replace(/[\s()‐‑–—-]/g, '')
  const personal =
    /(?<!\d)(?:86)?1[3-9]\d{9}(?!\d)|(?<!\d)\d{17}[\dXx](?!\d)|(?<!\d)[1-9]\d{7}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}(?!\d)/.test(
      digits,
    )
  const credential =
    /(?:密码|口令|密钥|验证码|激活码|令牌|授权码|访问凭证|token|password|passwd|api[ _-]?key|secret|bearer|authorization|cookie)["'”’]?\s*(?:[=:]|是|为|[a-z0-9_\-@!])|qh_[a-z0-9_-]{10,}|[a-z0-9_\-]{32,}|-----BEGIN [A-Z ]*PRIVATE KEY|qinghe2026!/i.test(
      plain,
    )

  const payment =
    /(?:流水号?|交易(?:单号|号|凭证)|支付(?:单号|凭证|码)|凭证号|发票(?:号|号码|代码)|银行卡号?|银行账号|收款账号|付款账号|卡号|cvv2?|cvc2?|iban)["'”’]?\s*(?:[=:]|是|为|[a-z0-9])/i.test(
      plain,
    ) || /(?<!\d)\d{16,19}(?!\d)/.test(digits)
  return personal || credential || payment
}
