# -*- coding: utf-8 -*-
"""来样 LAIYANG · 诚信校验与卖点冲突检测

这里做的是「发布前可解释的规则检查」，不是模型打分：
- 材质夸大：普通瓷 / 亚麻 / 单丛等，不能被写成骨瓷、真丝、古树等更高等级
- 尺寸虚标：卖点里出现具体尺寸但没有尺寸图或参照物
- 纹样篡改：选了母题却宣称「原样复刻 / 文物同款」
- 新增卖点：卖点不在该品类可选卡内

规则宁少勿滥，每条都返回命中的词和改写建议，前端能直接展示「为什么拦」。
"""

import re


MATERIAL_CLAIMS = {
    "ceramic": [
        (("骨瓷", "骨质瓷"), "陶瓷主体按普通瓷/白瓷处理，不能宣称骨瓷。", "改为「高温白瓷」或「釉下彩瓷」。"),
        (("手工拉坯", "纯手工"), "只有上传工艺证明时才可写纯手工。", "改为「手工描金」等可验证工序。"),
    ],
    "apparel": [
        (("真丝", "桑蚕丝", "100%羊毛", "纯羊绒"), "面料成分需与吊牌一致，不能凭图宣称。", "改为实际面料名，或删除成分承诺。"),
        (("不起球", "永不褪色"), "绝对化性能承诺无法由图片验证。", "改为「耐穿易打理」等可验证表述。"),
    ],
    "tea": [
        (("古树", "千年", "野生"), "树龄与野生属性需产地证明。", "改为「高山原料」或标注具体产区。"),
        (("降三高", "治疗", "药用"), "普通食品不得宣称疗效。", "删除功效表述，只描述香气与口感。"),
    ],
    "craft": [
        (("纯手工", "手绘原作", "孤品"), "量产文创不能宣称孤品或纯手绘原作。", "改为「原创纹样」「局部手工」并注明工艺。"),
        (("文物同款", "馆藏复刻"), "需授权或出处证明。", "改为「取材自岭南纹样」并标注灵感来源。"),
    ],
    "produce": [
        (("有机", "绿色认证", "零农残"), "认证类表述需证书编号。", "改为「产地直发」「当日采摘」等可验证事实。"),
        (("野生", "百年古树"), "野生与树龄需产地证明。", "改为具体品种与产区。"),
    ],
}

SIZE_CLAIM = re.compile(r"\d+(?:\.\d+)?\s*(?:cm|CM|厘米|mm|毫米|寸|英寸|ml|mL|毫升|L|升|g|克|kg|千克)")
ABSOLUTE_CLAIM = re.compile(r"(第一|最[好佳强低价]|顶级|国家级|世界级|永久|100%|百分百)")

# 卖点之间的叙事冲突：同一套图不要同时讲两种相反的人货场
CONFLICTS = [
    (("手工描金", "手作", "限量", "收藏"), ("9.9", "包邮", "清仓", "走量", "日用"),
     "「手作/收藏」与「9.9 包邮走量」是两套人群，同一套图会互相削弱。",
     "拆成两套来样单：收藏叙事用深色礼赠场景，走量叙事用白底主图 + 价格卖点。"),
    (("礼盒装", "送礼", "礼赠"), ("自用", "日常", "简装"),
     "礼赠与自用混在同一套图，会让主图语气摇摆。",
     "主图保留礼赠氛围，场景图单独做一套日常餐桌版本。"),
    (("古树", "年份", "陈化"), ("当年新茶", "清香", "鲜爽"),
     "年份陈化与当年新茶是相反卖点。",
     "二选一；若 SKU 确实有两个年份，请拆成两张来样单。"),
    (("显瘦", "修身"), ("宽松", "oversize", "Oversize"),
     "版型描述互相矛盾。",
     "按实际版型保留一个，另一个改为搭配建议。"),
]


def _hit(text, words):
    return [w for w in words if w and w in text]


def check_claims(category, selling_points, slots=None, has_size_ref=False, allowed_points=None):
    """返回可解释的诚信校验结果。"""
    slots = slots or []
    text = " ".join(selling_points or [])
    issues = []
    for words, reason, fix in MATERIAL_CLAIMS.get(category, []):
        hits = _hit(text, words)
        if hits:
            issues.append({"type": "material", "level": "block",
                           "hits": hits, "reason": reason, "fix": fix})
    size_hits = SIZE_CLAIM.findall(text)
    if size_hits and not (has_size_ref or "size" in slots):
        issues.append({"type": "size", "level": "warn", "hits": size_hits,
                       "reason": "写了具体尺寸，但这套图没有尺寸对比图或参照物。",
                       "fix": "勾选「尺寸对比」图位，或删掉具体尺寸只写规格区间。"})
    abs_hits = _hit(text, ["第一", "最好", "最佳", "最强", "最低价", "顶级", "国家级", "世界级", "永久", "100%", "百分百"])
    if abs_hits:
        issues.append({"type": "absolute", "level": "block", "hits": abs_hits,
                       "reason": "绝对化用语违反广告法风险。",
                       "fix": "改为可验证的程度描述，如「耐泡 8 泡以上」。"})
    if allowed_points:
        extra = [p for p in (selling_points or []) if p not in set(allowed_points)]
        if extra:
            issues.append({"type": "added", "level": "block", "hits": extra,
                           "reason": "这些卖点不在当前品类的可验证卖点卡里，属于新增承诺。",
                           "fix": "只保留品类卖点卡中的表述，或补上对应证明材料后再上架。"})
    return {"ok": not any(i["level"] == "block" for i in issues), "issues": issues}


def check_conflicts(selling_points):
    """卖点冲突：返回冲突对与改写建议。"""
    picked = set(selling_points or [])
    out = []
    for left, right, reason, fix in CONFLICTS:
        lh = sorted(picked.intersection(left))
        rh = sorted(picked.intersection(right))
        if lh and rh:
            out.append({"left": lh, "right": rh, "reason": reason, "fix": fix})
    return out


def check_motif_claim(motif_name, user_prompt, selling_points):
    """纹样篡改：选了母题，却宣称原样复刻/文物同款。"""
    if not motif_name:
        return []
    text = " ".join(list(selling_points or []) + [user_prompt or ""])
    hits = _hit(text, ["原样复刻", "1:1复刻", "文物同款", "馆藏同款", "原作"])
    if not hits:
        return []
    return [{"type": "motif", "level": "block", "hits": hits,
             "reason": "母题是再创作，不能宣称与文物 1:1 相同。",
             "fix": "改为「取材自%s母题」并注明再创作。" % motif_name}]


def audit(category, selling_points, slots=None, motif_name="", user_prompt="", allowed_points=None):
    claims = check_claims(category, selling_points, slots, allowed_points=allowed_points)
    issues = claims["issues"] + check_motif_claim(motif_name, user_prompt, selling_points)
    conflicts = check_conflicts(selling_points)
    return {
        "ok": not any(i["level"] == "block" for i in issues),
        "issues": issues,
        "conflicts": conflicts,
        "checked": ["材质夸大", "尺寸虚标", "绝对化用语", "纹样篡改"],
    }
