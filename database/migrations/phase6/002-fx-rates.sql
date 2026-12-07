-- Exchange rates, so mixed-currency money stops being added as if it were one.
--
-- Live data is 34,003 INR + 375 USD + 2,654 SAR across paid payments, and
-- every revenue figure summed those three into a single number with a rupee
-- sign on it. That understated real revenue by roughly two thirds: the true
-- figure is nearer 135,000 INR than the 37,032 the console reported. It is not
-- a rounding error but a category error, and it balanced perfectly while being
-- completely wrong, which is the hardest kind to notice.
--
-- Rates are stored per DATE rather than as one current value, because a
-- payment has to convert at the rate that applied when it was taken. Reaching
-- for today's rate would let last quarter's reported revenue move every time
-- somebody refreshes this table, and a historical figure that changes is not a
-- figure anyone can rely on.
--
-- The rate column is DECIMAL, never a float: this number is multiplied into
-- every converted amount, so it is the last place a binary rounding error
-- belongs.
--
-- Additive only: one new table, nothing existing is touched, so Phases 1-5
-- cannot be affected.

-- CreateTable
CREATE TABLE "FxRate" (
    "id" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "rate" DECIMAL(18,8) NOT NULL,
    "asOf" DATE NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FxRate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FxRate_currency_asOf_key" ON "FxRate"("currency", "asOf");
CREATE INDEX "FxRate_currency_asOf_idx" ON "FxRate"("currency", "asOf");
