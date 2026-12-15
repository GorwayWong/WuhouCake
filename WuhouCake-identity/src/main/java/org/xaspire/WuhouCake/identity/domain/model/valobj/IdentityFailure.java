package org.xaspire.WuhouCake.identity.domain.model.valobj;

public final class IdentityFailure extends RuntimeException {
    private final String code;
    private final int retryAfter;
    public IdentityFailure(String code) { this(code, 0); }
    public IdentityFailure(String code, int retryAfter) {
        super(code);
        this.code = code;
        this.retryAfter = retryAfter;
    }
    public int retryAfter() { return retryAfter; }
    public String code() { return code; }
}
