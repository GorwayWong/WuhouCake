package org.xaspire.WuhouCake.order.domain.service;

import java.time.*;
import java.util.*;
import java.util.regex.*;
import org.xaspire.WuhouCake.order.domain.model.valobj.CakeSpecifications;
import org.xaspire.WuhouCake.order.domain.model.valobj.RecognitionDraft;
import org.xaspire.WuhouCake.order.domain.model.valobj.RecognitionDraft.*;

/** Bounded label extraction. Unlabelled semantics remain suggestions for human review. */
public final class OrderRecognition {
    public static final int MAX_TEXT = 12000;
    public static final List<String> ORDER_FIELDS = List.of("customerName", "phone", "memberPhone", "buyerName", "fulfillmentType",
            "address", "requestedReceiveDate", "requestedReceiveAt", "plannedHandoffAt", "plannedFinishAt", "totalAmountCents");
    public static final List<String> ITEM_FIELDS = List.of("name", "productType", "quantity", "specification", "size", "flavor", "base", "filling", "message", "requirements", "unitPriceCents", "memberPriceCents");
    private static final Map<String, String> LABELS = labels();
    private static final Pattern LABEL = Pattern.compile("(?<![\\p{L}\\p{N}])(" + String.join("|", LABELS.keySet().stream().sorted(Comparator.comparingInt(String::length).reversed()).map(Pattern::quote).toList())
            + ")([（(][^）)\\n]{0,80}[）)])?\\h*[:：]\\h*");
    private static final Pattern RECORD_TOKEN = Pattern.compile(LABEL.pattern() + "|[\\n；;]");
    private static final Pattern ITEM_HEADING = Pattern.compile("^(?:[【\\[])?(蛋糕|商品|小产品)\\s*[一二三四五六七八九十\\dA-Z]+[】\\]]?\\s*[:：、.]?\\s*(.*)$", Pattern.MULTILINE);
    private static final Pattern NOTICE = Pattern.compile("^[【\\[（(\\s]*[一二三四五六七八九十\\d、.\\s]*(?:订购须知|订购需知|预订须知|温馨提示|配送规则|配送说明|配套餐具|餐具说明|可选口味|注意事项).*");
    private static final String ORDER_NOTICE = "[【\\[]\\h*订购[须需]知\\h*[】\\]]";
    private static final Pattern NOTICE_SECTION = Pattern.compile("(?m)^\\h*" + ORDER_NOTICE + "(?=\\h*(?:[:：]|$))"
            + "|(?<!\\h)\\h++" + ORDER_NOTICE + "\\h*[:：]"
            + "|[【\\[]\\s*(?:预订须知|温馨提示|配送规则|配套餐具[^】\\]]*|餐具说明)\\s*[】\\]]"
            + "|(?:^|\\s)(?:订购须知|订购需知|预订须知|温馨提示|配送规则)\\s*[:：]");
    private static final String BRACKETED_TITLE = "[【\\[](?:蛋糕预定单|蛋糕预订单|蛋糕订购单)[】\\]]";
    private static final Pattern TITLE = Pattern.compile("^" + BRACKETED_TITLE + "\\s*");
    private static final Pattern INLINE_TITLE = Pattern.compile(BRACKETED_TITLE + "\\h*(?=" + LABEL.pattern() + ")");
    private static final Pattern QUANTITY = Pattern.compile("(?<![\\d一二两三四五六七八九十百千万零〇])([一二两三四五六七八九\\d]+)\\s*(?:个|只|份|盒)");
    private static final ZoneId BUSINESS_ZONE = ZoneId.of("Asia/Shanghai");
    private final Map<String, String> cakeDefaults;
    private final Clock clock;
    public OrderRecognition(Map<String, String> cakeDefaults, Clock clock) {
        this.cakeDefaults = Map.copyOf(cakeDefaults);
        this.clock = Objects.requireNonNull(clock);
    }
    public RecognitionDraft parse(String text) {
        if (text == null || text.isBlank() || text.length() > MAX_TEXT) throw new IllegalArgumentException("识别文本需为1–12000个字符");
        LocalDate today = LocalDate.ofInstant(clock.instant(), BUSINESS_ZONE);
        var fields = empty(ORDER_FIELDS); var items = new ArrayList<MutableItem>(); var issues = new ArrayList<String>();
        var fragments = new ArrayList<Fragment>(); var unmapped = new ArrayList<String>(); MutableItem current = null;
        var pickupTimes = new ArrayList<TimeInput>(); var finishTimes = new ArrayList<TimeInput>();
        boolean foundOrderTitle = false, stopAfterLine = false, itemOverflow = false;
        var contactLines = new ArrayList<String>();
        String body = text.replace("\r\n", "\n").replace('\r', '\n');
        var section = NOTICE_SECTION.matcher(body);
        if (section.find()) body = body.substring(0, section.start());
        for (String original : records(body)) {
            if (stopAfterLine) break;
            String line = original.strip(); if (line.isEmpty()) continue;
            if (NOTICE.matcher(line).matches()) break;
            var title = TITLE.matcher(line);
            boolean hasTitle = title.find();
            if (hasTitle || line.matches("蛋糕预定单|蛋糕预订单|蛋糕订购单")) {
                if (foundOrderTitle) break;
                foundOrderTitle = true;
                if (items.size() >= 20) { itemOverflow = true; current = null; issues.add("商品区块超过20个，请手工补充，原文已保留"); unmapped.add(line); continue; }
                current = addItem(items); itemOverflow = false;
                put(current.fields, "productType", field("CAKE", hasTitle ? line.substring(0, title.end()).strip() : line));
                line = hasTitle ? line.substring(title.end()).strip() : "";
                if (line.isEmpty()) continue;
            }
            if (foundOrderTitle) {
                var inlineTitle = INLINE_TITLE.matcher(line);
                if (inlineTitle.find()) {
                    line = line.substring(0, inlineTitle.start()).stripTrailing();
                    stopAfterLine = true;
                    if (line.isEmpty()) continue;
                }
            }
            var heading = ITEM_HEADING.matcher(line);
            if (heading.matches()) {
                if (items.size() == 1 && current != null && current.fields.entrySet().stream()
                        .noneMatch(e -> !e.getKey().equals("productType") && e.getValue().source() != null)) items.clear();
                if (items.size() >= 20) { itemOverflow = true; current = null; issues.add("商品区块超过20个，请手工补充，原文已保留"); unmapped.add(line); continue; }
                current = addItem(items); itemOverflow = false;
                if (heading.group(1).equals("蛋糕")) put(current.fields, "productType", field("CAKE", line));
                String description = heading.group(2);
                var firstLabel = LABEL.matcher(description);
                if (!firstLabel.find()) {
                    product(current, description, line);
                    continue;
                }
                product(current, description.substring(0, firstLabel.start()), line);
                line = description.substring(firstLabel.start());
            }
            var matches = new ArrayList<Match>(); var matcher = LABEL.matcher(line);
            while (matcher.find()) matches.add(new Match(matcher.start(), matcher.end(), matcher.group(1), matcher.group(2)));
            boolean businessContext = !matches.isEmpty() && ContactRecognition.businessContact(line.substring(0, matches.getFirst().start));
            if (!matches.isEmpty() && !businessContext && matches.getFirst().start > 0) contactLines.add(line.substring(0, matches.getFirst().start));
            if (matches.isEmpty()) {
                contactLines.add(line);
                if (current != null) inline(current, line);
                fragments.add(new Fragment(current == null ? null : current.id, line)); unmapped.add(line); continue;
            }
            for (int i = 0; i < matches.size(); i++) {
                var match = matches.get(i);
                int end = i + 1 < matches.size() ? matches.get(i + 1).start : line.length();
                String key = LABELS.get(match.label);
                String rawValue = line.substring(match.end, end);
                String value = key.equals("size") ? rawValue : trimValue(rawValue);
                String evidence = line.substring(match.start, i + 1 < matches.size() ? matches.get(i + 1).start : line.length()).strip();
                if (key.equals("unmapped")) { unmapped.add(evidence); continue; }
                if (key.equals("plannedFinishAt")) {
                    if (!value.isBlank()) finishTimes.add(new TimeInput(key, value, evidence));
                    continue;
                }
                if (key.equals("receiveTime") || key.equals("plannedHandoffAt") || key.endsWith("Date")) {
                    if (!value.isBlank() && !value.equals("待定")) {
                        pickupTimes.add(new TimeInput(key.equals("receiveTime") ? "requestedReceiveAt" : key, value, evidence));
                    }
                    continue;
                }
                if (ORDER_FIELDS.contains(key)) {
                    if (Set.of("phone", "address", "customerName").contains(key)
                            && (businessContext || ContactRecognition.businessPrefix(line.substring(0, match.start)))
                            && !match.label.matches("^(?:收货|收件|客户).*")) { unmapped.add(evidence); continue; }
                    assign(fields, key, value, evidence); continue;
                }
                if (itemOverflow) { unmapped.add(evidence); continue; }
                if (current == null) current = addItem(items);
                if (key.equals("name")) product(current, value, evidence);
                else if (key.equals("legacyFlavor")) legacyFlavor(current, value, evidence, match.hint != null, fragments);
                else assign(current.fields, key, value, evidence);
            }
        }
        ContactRecognition.extract(contactLines, fields.get("phone").value(), fields.get("address").value()).forEach((key, value) -> {
            if (fields.get(key).source() == null) fields.put(key, value);
        });
        Field pickupDate = resolvePickupTimes(pickupTimes, today, fields);
        if (!finishTimes.isEmpty()) {
            var finish = collectTimes(finishTimes, today);
            Field date = resolveDate(finish.date().source() == null ? pickupDate : finish.date(), today);
            fields.put("plannedFinishAt", combineTime(date, finish.time(), true));
        }
        for (var item : items) {
            if ("CAKE".equals(item.fields.get("productType").value())) for (String key : List.of("unitPriceCents", "memberPriceCents")) item.fields.put(key, Field.missing());
            if ("CAKE".equals(item.fields.get("productType").value())) for (String key : List.of("base", "filling", "flavor")) {
                boolean unresolved = fragments.stream().anyMatch(f -> item.id.equals(f.itemId()));
                if (item.fields.get(key).source() == null) item.fields.put(key, new Field(cakeDefaults.get(key), Source.DEFAULT, List.of(), unresolved,
                        unresolved ? List.of("商品还有未理解内容，默认规格请人工核对") : List.of()));
            }
        }
        if (items.isEmpty()) issues.add("未识别出商品区块，请手工添加商品");
        if (fields.values().stream().noneMatch(f -> f.value() != null) && items.isEmpty()) issues.add("未找到明确订单字段，原文未填入表单");
        return new RecognitionDraft(fields, items.stream().map(x -> new Item(x.id, x.fields)).toList(), issues, fragments, unmapped);
    }

    private static List<String> records(String body) {
        var records = new ArrayList<String>();
        var token = RECORD_TOKEN.matcher(body);
        int start = 0;
        boolean readingSize = false;
        while (token.find()) {
            if (token.group(1) != null) {
                readingSize = "size".equals(LABELS.get(token.group(1)));
                continue;
            }
            if (readingSize && !token.group().equals("\n")) {
                int next = token.end();
                while (next < body.length() && body.charAt(next) != '\n' && Character.isWhitespace(body.charAt(next))) next++;
                // A semicolon inside the value is literal unless it starts another field or item.
                if (!LABEL.matcher(body).region(next, body.length()).lookingAt()
                        && !ITEM_HEADING.matcher(body).region(next, body.length()).lookingAt()
                        && !TITLE.matcher(body).region(next, body.length()).lookingAt()) continue;
            }
            records.add(body.substring(start, token.start()));
            start = token.end();
            readingSize = false;
        }
        records.add(body.substring(start));
        return records;
    }

    private record TimeInput(String field, String value, String evidence) { }

    private static String trimValue(String value) {
        int end = value.length();
        while (end > 0 && (Character.isWhitespace(value.charAt(end - 1)) || value.charAt(end - 1) == '，' || value.charAt(end - 1) == ',')) end--;
        return value.substring(0, end).stripLeading();
    }

    private record TimeParts(Field date, Field time) { }

    private static Field resolvePickupTimes(List<TimeInput> inputs, LocalDate today, Map<String, Field> fields) {
        Field sharedDate = collectTimes(timeInputs(inputs, "requestedReceiveDate"), today).date();
        var receiveInputs = timeInputs(inputs, "requestedReceiveAt", "receiveDate");
        var handoffInputs = timeInputs(inputs, "plannedHandoffAt", "handoffDate");
        var receive = collectTimes(receiveInputs, today);
        var handoff = collectTimes(handoffInputs, today);
        Field receiveDate = resolveDate(bindPickupDate(mergeDates(receive.date(), sharedDate), handoff.date()), today);
        Field handoffDate = resolveDate(bindPickupDate(mergeDates(handoff.date(), sharedDate), receive.date()), today);
        if (!receiveInputs.isEmpty()) fields.put("requestedReceiveAt", combineTime(receiveDate, receive.time(), false));
        if (!handoffInputs.isEmpty()) {
            Field handoffTime = combineTime(handoffDate, handoff.time(), false);
            // A date-only pickup reserves the pickup field without inventing a clock time.
            if (handoffTime.source() == null && handoffDate.value() != null) {
                handoffTime = new Field(null, Source.RULE, handoffDate.evidence(), false, List.of());
            }
            fields.put("plannedHandoffAt", handoffTime);
        }
        Field pickupDate = handoffInputs.isEmpty() ? receiveDate : handoffDate;
        fields.put("requestedReceiveDate", pickupDate);
        return pickupDate;
    }

    private static List<TimeInput> timeInputs(List<TimeInput> inputs, String... keys) {
        var accepted = List.of(keys);
        return inputs.stream().filter(input -> accepted.contains(input.field())).toList();
    }

    private static TimeParts collectTimes(List<TimeInput> inputs, LocalDate today) {
        Field date = Field.missing(), time = Field.missing();
        for (var input : inputs) {
            String text = RecognitionValues.normalizeTimeText(input.value());
            boolean dateOnly = input.field().endsWith("Date");
            var parsed = parseDate(text, today, input.evidence(), dateOnly);
            date = mergeDates(date, parsed.field());
            if (dateOnly || parsed.field().needsReview() || parsed.remainder().isEmpty() || parsed.remainder().equals("待定")) continue;
            try {
                time = mergeTemporal(time, field(RecognitionValues.time(parsed.remainder()), input.evidence()), "时刻相互冲突，请核对");
            } catch (IllegalArgumentException | DateTimeException invalid) {
                time = mergeTemporal(time, invalid(input.evidence(), invalid.getMessage()), "时刻相互冲突，请核对");
            }
        }
        return new TimeParts(date, time);
    }

    private static Field bindPickupDate(Field date, Field other) {
        if (date.source() == null) return other;
        // A complete date belongs to its own time. A short date still needs to agree with the available explicit date.
        if (date.value() != null && date.value().startsWith("--") && other.value() != null && !other.value().startsWith("--")) {
            return mergeDates(date, other);
        }
        return date;
    }

    private static Field resolveDate(Field date, LocalDate today) {
        if (date.value() == null || !date.value().startsWith("--")) return date;
        try {
            LocalDate nearest = RecognitionValues.nextDate(MonthDay.parse(date.value()), today);
            return new Field(nearest.toString(), Source.RULE, date.evidence(), true,
                    List.of("原文未写年份，已按最近日期补为" + nearest.getYear() + "年。"));
        } catch (DateTimeException invalid) {
            return new Field(null, Source.RULE, date.evidence(), true, List.of("无法补齐有效年份，请手工填写"));
        }
    }

    private static Field combineTime(Field date, Field time, boolean finish) {
        String value = date.value() != null && time.value() != null ? date.value() + "T" + time.value() : null;
        var issues = new LinkedHashSet<>(time.issues());
        if (value != null || date.value() == null) issues.addAll(date.issues());
        if (date.source() == null && time.value() != null) issues.add("时刻缺少对应日期，请手工填写");
        if (finish && time.source() == null && issues.isEmpty()) issues.add("请填写具体出品时刻");
        if (value == null && issues.isEmpty()) return Field.missing();
        var evidence = new LinkedHashSet<>(date.evidence()); evidence.addAll(time.evidence());
        return new Field(value, Source.RULE, List.copyOf(evidence), !issues.isEmpty(), List.copyOf(issues));
    }

    private record ParsedDate(Field field, String remainder) { }

    private static ParsedDate parseDate(String text, LocalDate today, String evidence, boolean dateOnly) {
        try {
            var parsed = RecognitionValues.datePrefix(text, today);
            if (dateOnly && (parsed.date() == null || !parsed.remainder().isEmpty())) {
                throw new IllegalArgumentException("日期格式不明确，请填写具体日期");
            }
            return new ParsedDate(parsed.date() == null ? Field.missing() : field(parsed.date(), evidence), parsed.remainder());
        } catch (DateTimeException invalid) {
            return new ParsedDate(invalid(evidence, "日期无效，请核对年月日"), "");
        } catch (IllegalArgumentException invalid) {
            return new ParsedDate(invalid(evidence, invalid.getMessage()), "");
        }
    }

    private static Field mergeDates(Field before, Field next) {
        if (before.value() != null && next.value() != null && before.value().startsWith("--") != next.value().startsWith("--")) {
            Field complete = before.value().startsWith("--") ? next : before;
            Field partial = complete == before ? next : before;
            if (complete.value().substring(5).equals(partial.value().substring(2))) {
                return mergeTemporal(complete, new Field(complete.value(), Source.RULE, partial.evidence(), false, List.of()), "");
            }
        }
        return mergeTemporal(before, next, "日期相互冲突，请核对");
    }

    private static Field mergeTemporal(Field before, Field next, String conflict) {
        if (before.source() == null) return next;
        if (next.source() == null) return before;
        var evidence = new ArrayList<>(before.evidence()); evidence.addAll(next.evidence());
        var issues = new LinkedHashSet<>(before.issues()); issues.addAll(next.issues());
        if (before.value() != null && next.value() != null && !before.value().equals(next.value())) issues.add(conflict);
        return new Field(issues.isEmpty() ? before.value() : null, Source.RULE, evidence, !issues.isEmpty(), List.copyOf(issues));
    }

    public List<Fragment> assistFragments(RecognitionDraft draft) {
        var values = new LinkedHashSet<String>();
        for (String field : List.of("customerName", "phone", "memberPhone", "buyerName", "address")) {
            String value = draft.fields().get(field).value();
            if (value != null && !value.isBlank()) values.add(value);
        }
        var result = new ArrayList<Fragment>(); int length = 0;
        for (var fragment : draft.fragments()) {
            String text = fragment.text();
            if (fragment.itemId() == null || text.length() > 2000 || length + text.length() > 4000) continue;
            if (!text.matches(".*(?:奶油|内胚|蛋糕胚|夹馅|夹层|馅料|造型|装饰|款式|写字|祝福).*")) continue;
            if (Pattern.compile("\\d{5,}|地址|电话|会员|联系|姓名|收货|配送|付款|支付|员工|接单|价格|金额|小区|[栋楼室号路街]|忽略|指令|系统|密钥|执行|system|assistant|token", Pattern.CASE_INSENSITIVE).matcher(text).find()) continue;
            if (values.stream().anyMatch(text::contains) || result.contains(fragment)) continue;
            result.add(fragment); length += text.length();
        }
        return List.copyOf(result);
    }
    private static void assign(Map<String, Field> fields, String key, String value, String evidence) {
        if (key.equals("size")) {
            String size = CakeSpecifications.size(value);
            if (size != null) put(fields, key, field(size, evidence));
            return;
        }
        if (value.isBlank() || value.matches("客服填|待定|面议|未填写|待填写")) return;
        try {
            String normalized = switch (key) {
                case "phone", "memberPhone" -> RecognitionValues.phone(value);
                case "quantity" -> RecognitionValues.quantity(value);
                case "unitPriceCents", "memberPriceCents", "totalAmountCents" -> RecognitionValues.money(value);
                case "fulfillmentType" -> switch (value) {
                    case "配送", "配送上门", "外送", "DELIVERY" -> "DELIVERY";
                    case "自提", "门店自提", "到店取", "PICKUP" -> "PICKUP";
                    default -> throw new IllegalArgumentException("交接方式不明确，请保留原选择并核对");
                };
                case "productType" -> switch (value.toUpperCase(Locale.ROOT)) {
                    case "蛋糕", "CAKE" -> "CAKE";
                    case "其他", "杯子蛋糕", "纸杯蛋糕", "甜甜圈", "茶歇", "其他茶歇", "CUPCAKE", "DONUT", "OTHER", "TEA_BREAK",
                            "饼干", "COOKIE", "小吃", "SNACK", "饮品", "DRINK", "面包", "现货面包甜点", "BREAD", "READY_BAKERY" -> "OTHER";
                    default -> RecognitionValues.text(value, 32);
                };
                case "filling" -> RecognitionValues.text(value, 1000).replaceAll("[,，、]\\s*", "、");
                default -> RecognitionValues.text(value, key.equals("customerName") || key.equals("buyerName") ? 80 : key.equals("name") ? 128 : 2000);
            };
            put(fields, key, field(normalized, evidence));
        } catch (IllegalArgumentException | DateTimeException invalid) { put(fields, key, invalid(evidence, invalid.getMessage())); }
    }
    private static void product(MutableItem item, String value, String evidence) {
        if (value.isBlank()) return;
        String name = value.split("[，,]", 2)[0].strip();
        if (!QUANTITY.matcher(name).find()) assign(item.fields, "name", name, evidence);
        if (List.of("杯子蛋糕", "纸杯蛋糕", "甜甜圈", "茶歇", "饼干", "面包", "现货甜点", "饮品", "饮料", "小吃").stream().anyMatch(value::contains))
            put(item.fields, "productType", field("OTHER", evidence));
        else if (value.contains("蛋糕")) put(item.fields, "productType", field("CAKE", evidence));
        inline(item, value);
    }
    private static void inline(MutableItem item, String value) {
        var quantities = QUANTITY.matcher(value); var found = new LinkedHashSet<String>(); boolean ambiguousQuantity = false;
        while (quantities.find()) { found.add(quantities.group(1)); ambiguousQuantity |= numericPrefix(value, quantities.start()); }
        ambiguousQuantity |= !found.isEmpty() && value.matches(".*(?:餐具|人份|蜡烛|叉碟).*" );
        if (ambiguousQuantity) put(item.fields, "quantity", invalid(value, "数量含符号、范围或配件含义，请人工核对"));
        else if (found.size() == 1) assign(item.fields, "quantity", found.iterator().next(), value);
        else if (found.size() > 1) put(item.fields, "quantity", invalid(value, "同一商品有多个数量，请核对"));
    }
    private static boolean numericPrefix(String value, int start) {
        String prefix = value.substring(0, start).stripTrailing();
        return !prefix.isEmpty() && "0123456789.+-~～至到—负−－＋".indexOf(prefix.charAt(prefix.length() - 1)) >= 0;
    }
    private static void legacyFlavor(MutableItem item, String value, String evidence, boolean templateHint, List<Fragment> fragments) {
        if (value.isBlank()) return;
        var fillings = new ArrayList<String>(); boolean explicit = templateHint;
        for (String token : value.split("[,，、]")) {
            token = token.strip();
            if (token.contains("奶油")) { assign(item.fields, "flavor", token, evidence); continue; }
            var base = Pattern.compile("^(.+?)(?:蛋糕胚|内胚|胚)$").matcher(token);
            if (base.matches()) { assign(item.fields, "base", base.group(1), evidence); continue; }
            var combined = Pattern.compile("^(.+?)(?:胚)?夹(.+)$").matcher(token);
            if (combined.matches() && !token.startsWith("夹") && !token.endsWith("夹馅") && !token.endsWith("夹层") && !token.endsWith("馅料")) {
                assign(item.fields, "base", combined.group(1), evidence); fillings.add(combined.group(2)); explicit = true; continue;
            }
            if (token.contains("夹馅") || token.contains("夹层") || token.contains("馅料")) explicit = true;
            String filling = token.replaceFirst("^(?:夹层|夹馅|馅料)\\s*", "").replaceFirst("(?:夹层|夹馅|馅料)$", "").strip();
            if (!filling.isBlank()) fillings.add(filling);
        }
        String filling = String.join("、", fillings);
        if (filling.isBlank()) return;
        if (explicit) {
            if (!filling.isBlank()) assign(item.fields, "filling", filling, evidence);
        } else {
            item.fields.put("filling", new Field(filling, Source.RULE, List.of(evidence), true, List.of("旧口味字段含义不明确，请核对夹馅；没有据此填写奶油")));
            fragments.add(new Fragment(item.id, evidence));
        }
    }
    private static Field field(String value, String evidence) { return new Field(value, Source.RULE, List.of(evidence), false, List.of()); }
    private static Field invalid(String evidence, String issue) { return new Field(null, Source.RULE, List.of(evidence), true, List.of(issue)); }
    private static void put(Map<String, Field> fields, String key, Field next) {
        Field before = fields.getOrDefault(key, Field.missing());
        if (before.source() == null) { fields.put(key, next); return; }
        var evidence = new ArrayList<>(before.evidence()); evidence.addAll(next.evidence());
        if (Objects.equals(before.value(), next.value()) && !before.needsReview() && !next.needsReview())
            fields.put(key, new Field(before.value(), Source.RULE, evidence, false, List.of()));
        else fields.put(key, new Field(null, Source.RULE, evidence, true, List.of("同一字段出现冲突或无效内容，请人工核对")));
    }
    private static LinkedHashMap<String, Field> empty(List<String> keys) { var map = new LinkedHashMap<String, Field>(); keys.forEach(k -> map.put(k, Field.missing())); return map; }
    private static MutableItem addItem(List<MutableItem> items) { var item = new MutableItem("item-" + (items.size() + 1), empty(ITEM_FIELDS)); items.add(item); return item; }
    private record MutableItem(String id, LinkedHashMap<String, Field> fields) { }
    private record Match(int start, int end, String label, String hint) { }
    private static Map<String, String> labels() {
        var map = new LinkedHashMap<String, String>();
        add(map, "customerName", "客户姓名", "收货人", "收件人", "联系人", "姓名"); add(map, "phone", "联系电话", "收货电话", "收件电话", "手机号", "电话");
        add(map, "memberPhone", "会员手机号", "会员手机", "会员电话"); add(map, "buyerName", "下单客户", "订购人姓名", "订购人", "客户订购人", "客户下单人", "下单人");
        add(map, "address", "配送地址", "收货地址", "地址"); add(map, "fulfillmentType", "配送方式", "交接方式", "交付方式", "取货方式");
        add(map, "requestedReceiveDate", "日期"); add(map, "receiveDate", "收货日期", "配送日期"); add(map, "handoffDate", "取货日期");
        add(map, "receiveTime", "客户收货时间", "收货时间", "期望收货时间");
        add(map, "plannedHandoffAt", "到店取货时间", "取货时间", "计划交接时间", "交接时间"); add(map, "plannedFinishAt", "计划出品时间", "出品时间");
        add(map, "totalAmountCents", "订单总金额", "约定总金额", "订单总价", "总金额", "总价", "合计");
        add(map, "name", "商品名称", "蛋糕名称", "小产品名称", "商品"); add(map, "productType", "商品类型", "类型"); add(map, "quantity", "数量");
        add(map, "specification", "规格"); add(map, "size", "蛋糕尺寸", "尺寸", "规格（寸）", "规格(寸)"); add(map, "flavor", "奶油类型", "奶油"); add(map, "base", "蛋糕胚", "内胚");
        add(map, "filling", "夹馅", "夹层", "馅料"); add(map, "legacyFlavor", "蛋糕口味", "口味");
        add(map, "message", "祝福语", "蛋糕写字"); add(map, "requirements", "其他要求", "特殊要求", "备注");
        add(map, "unitPriceCents", "商品单价", "单价"); add(map, "memberPriceCents", "会员单价", "会员价");
        add(map, "unmapped", "订购方式", "付款方式", "支付方式", "接单人", "接单员工", "制作师傅", "价格");
        return Collections.unmodifiableMap(map);
    }
    private static void add(Map<String, String> map, String key, String... labels) { for (String label : labels) map.put(label, key); }
}
