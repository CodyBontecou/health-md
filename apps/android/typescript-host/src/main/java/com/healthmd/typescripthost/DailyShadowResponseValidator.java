package com.healthmd.typescripthost;

import java.util.HashMap;
import java.util.Map;

/** Strict bounded response JSON; duplicate decoded keys are rejected at every nesting level. */
public final class DailyShadowResponseValidator {
    private DailyShadowResponseValidator() {}
    public static final class Failure extends Exception {
        private static final long serialVersionUID = 1L;
        Failure() { super("host_output_invalid"); }
    }
    /** Null means valid nonterminal envelope. A fixed terminal code retires the native owner. */
    public static String validate(String source) throws Failure {
        Value root = parse(source, 98304);
        if (root.object == null || root.object.size() != 2) throw bad();
        Value ok = root.object.get("ok");
        if (ok == null || ok.kind != 'b') throw bad();
        if ("true".equals(ok.text)) {
            if (!root.object.containsKey("result")) throw bad();
            return null;
        }
        Value error = root.object.get("error");
        if (error == null || error.object == null || error.object.size() != 3) throw bad();
        String stage = string(error.object.get("stage"));
        String code = string(error.object.get("code"));
        string(error.object.get("message"));
        if (!("host".equals(stage) || "semantic".equals(stage) || "render".equals(stage))) throw bad();
        return "host".equals(stage) && DailyShadowBridgeCodec.terminalHostCode(code) ? code : null;
    }
    /** Pure syntax/UTF16/UTF8/depth/duplicate validation for a bounded native semantic handoff. */
    public static void validateJson(String source, int maximumBytes) throws Failure {
        if (maximumBytes < 1 || maximumBytes > 33554432) throw bad();
        parse(source, maximumBytes);
    }
    private static Value parse(String source, int maximumBytes) throws Failure {
        if (!DailyShadowBridgeCodec.boundedText(source, maximumBytes)) throw bad();
        Reader reader = new Reader(source, maximumBytes);
        Value root = reader.value(1);
        reader.space(); if (reader.position != source.length()) throw bad();
        return root;
    }
    private static String string(Value value) throws Failure {
        if (value == null || value.kind != 's') throw bad(); return value.text;
    }
    private static Failure bad() { return new Failure(); }
    private static final class Value {
        final char kind;
        final String text;
        final Map<String, Value> object;
        Value(char kind, String text, Map<String, Value> object) { this.kind = kind; this.text = text; this.object = object; }
    }
    private static final class Reader {
        final String source;
        int position;
        final int maximumBytes;
        Reader(String source, int maximumBytes) { this.source = source; this.maximumBytes = maximumBytes; }
        char peek() { return position < source.length() ? source.charAt(position) : '\0'; }
        void space() { while (peek() == ' ' || peek() == '\t' || peek() == '\n' || peek() == '\r') position++; }
        boolean take(char c) { if (peek() != c) return false; position++; return true; }
        void token(char c) throws Failure { space(); if (!take(c)) throw bad(); }
        Value value(int depth) throws Failure {
            if (depth > 64) throw bad();
            space(); char c = peek();
            if (c == '{') {
                position++; space(); Map<String, Value> fields = new HashMap<>();
                if (!take('}')) {
                    do {
                        String key = text(); token(':');
                        if (fields.containsKey(key)) throw bad();
                        fields.put(key, value(depth + 1)); space();
                        if (take('}')) break;
                        token(',');
                    } while (true);
                }
                return new Value('o', null, fields);
            }
            if (c == '[') {
                position++; space();
                if (!take(']')) {
                    do { value(depth + 1); space(); if (take(']')) break; token(','); } while (true);
                }
                return new Value('a', null, null);
            }
            if (c == '"') return new Value('s', text(), null);
            for (String literal : new String[] {"true", "false", "null"}) {
                if (source.startsWith(literal, position)) {
                    position += literal.length(); return new Value(literal.equals("null") ? 'z' : 'b', literal, null);
                }
            }
            // RFC8259 number token; no ambient double conversion or precision loss.
            take('-');
            if (!take('0')) {
                if (peek() < '1' || peek() > '9') throw bad();
                digits();
            }
            if (take('.')) { if (!digit()) throw bad(); digits(); }
            if (take('e') || take('E')) { if (!take('+')) take('-'); if (!digit()) throw bad(); digits(); }
            return new Value('n', null, null);
        }
        boolean digit() { return peek() >= '0' && peek() <= '9'; }
        void digits() { while (digit()) position++; }
        String text() throws Failure {
            token('"'); StringBuilder output = new StringBuilder();
            while (true) {
                if (position >= source.length()) throw bad();
                char c = source.charAt(position++);
                if (c == '"') break;
                if (c < 32) throw bad();
                if (c == '\\') {
                    if (position >= source.length()) throw bad(); c = source.charAt(position++);
                    switch (c) {
                        case '"': case '\\': case '/': break;
                        case 'b': c = '\b'; break; case 'f': c = '\f'; break;
                        case 'n': c = '\n'; break; case 'r': c = '\r'; break; case 't': c = '\t'; break;
                        case 'u':
                            if (position + 4 > source.length()) throw bad(); int unit = 0;
                            for (int j = 0; j < 4; j++) {
                                char h = source.charAt(position++);
                                int d = h >= '0' && h <= '9' ? h - '0' : h >= 'a' && h <= 'f' ? h - 'a' + 10
                                        : h >= 'A' && h <= 'F' ? h - 'A' + 10 : -1;
                                if (d < 0) throw bad(); unit = unit * 16 + d;
                            }
                            c = (char) unit; break;
                        default: throw bad();
                    }
                }
                output.append(c);
            }
            String result = output.toString();
            if (!DailyShadowBridgeCodec.boundedText(result, maximumBytes)) throw bad(); return result;
        }
    }
}
