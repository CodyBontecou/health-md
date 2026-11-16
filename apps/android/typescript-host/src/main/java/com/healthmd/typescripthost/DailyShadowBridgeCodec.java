package com.healthmd.typescripthost;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;

/** Closed, bounded bridge grammar. No ambient Android service or generic object decoder. */
final class DailyShadowBridgeCodec {
    private DailyShadowBridgeCodec() {}

    static final class Failure extends Exception {
        private static final long serialVersionUID = 1L;
        final String code;
        Failure(String code) { super(code); this.code = code; }
    }

    static boolean boundedText(String value, int maximumBytes) {
        return value != null && value.length() <= maximumBytes
                && wellFormed(value) && value.getBytes(StandardCharsets.UTF_8).length <= maximumBytes;
    }

    /** Match the portable control validator's order and fixed error classifications. */
    static void validateControl(String value) throws Failure {
        if (value == null) throw bad();
        if (value.length() > 1024) throw limit();
        if (!wellFormed(value)) throw bad();
        if (value.getBytes(StandardCharsets.UTF_8).length > 1024) throw limit();
    }

    private static boolean wellFormed(String value) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (Character.isHighSurrogate(c)) {
                if (++i >= value.length() || !Character.isLowSurrogate(value.charAt(i))) return false;
            } else if (Character.isLowSurrogate(c)) return false;
        }
        return true;
    }

    static boolean terminalHostCode(String code) {
        return "host_unavailable".equals(code) || "host_output_invalid".equals(code)
                || "host_disposed".equals(code);
    }

    static byte[] decodeChunk(String value) throws Failure {
        if (value == null) throw bad();
        if (value.length() > 87_384) throw limit();
        if (value.length() % 4 != 0) throw bad();
        int padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (i >= value.length() - padding) { if (c != '=') throw bad(); }
            else if (!(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z'
                    || c >= '0' && c <= '9' || c == '+' || c == '/')) throw bad();
        }
        if ((long) value.length() / 4 * 3 - padding > 65_536) throw limit();
        try {
            byte[] bytes = Base64.getDecoder().decode(value);
            if (!Base64.getEncoder().encodeToString(bytes).equals(value)) throw bad();
            return bytes;
        } catch (IllegalArgumentException error) { throw bad(); }
    }

    static String dispatch(DailyShadowMemoryStore store, String operation, String json, String chunk)
            throws Failure, DailyShadowMemoryStore.StoreException {
        if (!boundedText(json, 1_024)) throw bad();
        Args args = new Args(json);
        boolean byteOperation = "sha_update".equals(operation) || "spool_append".equals(operation);
        byte[] bytes = decodeChunk(chunk);
        if (!byteOperation && bytes.length != 0) throw bad();
        switch (operation == null ? "" : operation) {
            case "sha_create": args.keys(); return quote(store.createHash());
            case "sha_update": args.keys("handle"); store.updateHash(args.string("handle"), bytes); break;
            case "sha_finish": args.keys("handle"); return quote(store.finishHash(args.string("handle")));
            case "sha_discard": args.keys("handle"); store.discardHash(args.string("handle")); break;
            case "spool_begin": args.keys("purpose", "maximumByteCountDecimal");
                return quote(store.beginSpool(args.string("purpose"), args.string("maximumByteCountDecimal")));
            case "spool_append": args.keys("handle", "offsetDecimal");
                store.appendSpool(args.string("handle"), args.string("offsetDecimal"), bytes); break;
            case "spool_seal": args.keys("handle", "byteCountDecimal", "sha256");
                store.sealSpool(args.string("handle"), args.string("byteCountDecimal"), args.string("sha256")); break;
            case "spool_read": args.keys("handle", "offsetDecimal", "maximumBytes");
                return quote(Base64.getEncoder().encodeToString(store.readSpool(args.string("handle"),
                        args.string("offsetDecimal"), args.integer("maximumBytes"))));
            case "spool_drop": args.keys("handle"); store.dropSpool(args.string("handle")); break;
            case "tick": args.keys(); break;
            default: throw new Failure("host_scope_unsupported");
        }
        return "null";
    }

    // Native result strings are UUID, SHA256 or canonical Base64, never caller-controlled text.
    private static String quote(String value) { return "\"" + value + "\""; }
    private static Failure bad() { return new Failure("host_sequence_invalid"); }
    private static Failure limit() { return new Failure("host_limit_exceeded"); }

    /** JSON strings and canonical unsigned integer tokens only; rejects duplicate decoded keys. */
    private static final class Args {
        final String source;
        int position;
        final Map<String, String> strings = new HashMap<>();
        final Map<String, String> integers = new HashMap<>();
        Args(String source) throws Failure {
            this.source = source;
            token('{'); whitespace();
            if (!take('}')) {
                do {
                    String key = text(); token(':'); whitespace();
                    if (strings.containsKey(key) || integers.containsKey(key)) throw bad();
                    if (peek() == '"') strings.put(key, text());
                    else {
                        int start = position;
                        while (peek() >= '0' && peek() <= '9') position++;
                        if (position == start || position - start > 10
                                || position - start > 1 && source.charAt(start) == '0') throw bad();
                        integers.put(key, source.substring(start, position));
                    }
                    whitespace();
                    if (take('}')) break;
                    token(',');
                } while (true);
            }
            whitespace(); if (position != source.length()) throw bad();
        }
        void keys(String... keys) throws Failure {
            if (strings.size() + integers.size() != keys.length) throw bad();
            for (String key : keys) if (!strings.containsKey(key) && !integers.containsKey(key)) throw bad();
        }
        String string(String key) throws Failure {
            String value = strings.get(key); if (value == null) throw bad(); return value;
        }
        int integer(String key) throws Failure {
            try { if (!integers.containsKey(key)) throw bad(); return Integer.parseInt(integers.get(key)); }
            catch (NumberFormatException error) { throw bad(); }
        }
        char peek() { return position < source.length() ? source.charAt(position) : '\0'; }
        boolean take(char c) { if (peek() != c) return false; position++; return true; }
        void token(char c) throws Failure { whitespace(); if (!take(c)) throw bad(); }
        void whitespace() { while (peek() == ' ' || peek() == '\t' || peek() == '\n' || peek() == '\r') position++; }
        String text() throws Failure {
            token('"'); StringBuilder value = new StringBuilder();
            while (true) {
                if (position >= source.length()) throw bad();
                char c = source.charAt(position++);
                if (c == '"') break;
                if (c < 32) throw bad();
                if (c == '\\') {
                    if (position >= source.length()) throw bad();
                    c = source.charAt(position++);
                    switch (c) {
                        case '"': case '\\': case '/': break;
                        case 'b': c = '\b'; break; case 'f': c = '\f'; break;
                        case 'n': c = '\n'; break; case 'r': c = '\r'; break; case 't': c = '\t'; break;
                        case 'u':
                            if (position + 4 > source.length()) throw bad();
                            int unit = 0;
                            for (int j = 0; j < 4; j++) {
                                char hex = source.charAt(position++);
                                int digit = hex >= '0' && hex <= '9' ? hex - '0'
                                        : hex >= 'a' && hex <= 'f' ? hex - 'a' + 10
                                        : hex >= 'A' && hex <= 'F' ? hex - 'A' + 10 : -1;
                                if (digit < 0) throw bad(); unit = unit * 16 + digit;
                            }
                            c = (char) unit; break;
                        default: throw bad();
                    }
                }
                value.append(c);
            }
            String result = value.toString(); if (!wellFormed(result)) throw bad(); return result;
        }
    }
}
