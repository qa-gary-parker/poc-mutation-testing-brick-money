<?php

declare(strict_types=1);

namespace Brick\Money\Tests;

use Brick\Money\Context\CashContext;
use Brick\Money\Context\DefaultContext;
use Brick\Money\Exception\UnknownCurrencyException;
use Brick\Money\IsoCurrencyProvider;

class CandidateTest extends AbstractTestCase
{
    public function testUnknownCurrencyCodeMessage(): void
    {
        $this->expectException(UnknownCurrencyException::class);
        $this->expectExceptionMessage('Unknown currency code: XYZ.');
        IsoCurrencyProvider::getInstance()->getCurrency('XYZ');
    }

    public function testUnknownNumericCurrencyCodeMessage(): void
    {
        $this->expectException(UnknownCurrencyException::class);
        $this->expectExceptionMessage('Unknown numeric currency code: 999999.');
        IsoCurrencyProvider::getInstance()->getCurrencyByNumericCode(999999);
    }

    public function testNoCurrencyForCountryMessage(): void
    {
        $this->expectException(UnknownCurrencyException::class);
        $this->expectExceptionMessage('No currency found for country XX.');
        IsoCurrencyProvider::getInstance()->getCurrencyForCountry('XX');
    }

    public function testCashContextIsEqualTo(): void
    {
        self::assertTrue((new CashContext(5))->isEqualTo(new CashContext(5)));
        self::assertFalse((new CashContext(5))->isEqualTo(new CashContext(10)));
        self::assertFalse((new CashContext(5))->isEqualTo(new DefaultContext()));
    }
}
