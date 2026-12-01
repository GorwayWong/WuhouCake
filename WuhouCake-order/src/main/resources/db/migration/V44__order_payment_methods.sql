ALTER TABLE cake_order ADD COLUMN payment_methods text[] NOT NULL DEFAULT '{}';
UPDATE cake_order SET payment_methods = ARRAY[payment_method::text]
WHERE payment_method IS NOT NULL AND payment_method != 'UNPAID';
ALTER TABLE cake_order ADD CONSTRAINT cake_order_payment_methods_check CHECK (
    (payment_status = 'PAID' OR cardinality(payment_methods) = 0)
    AND payment_methods <@ ARRAY['UNIONPAY','MEMBER_CARD','BANK_TRANSFER','SERVICE_WECHAT','WECHAT_PAY',
        'CASH','DOUYIN_GROUP_BUY','MEITUAN_GROUP_BUY','YINBAO_PAY']::text[]
);
