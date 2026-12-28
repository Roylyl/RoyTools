// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"encoding/json"
	"errors"
	"github.com/metacubex/mihomo/roytools/subscription"
)

type normalizedSubscription = subscription.Result

const subscriptionLimit = subscription.MaxBytes
const maxSubscriptionNodes = subscription.MaxNodes

func normalizeSubscription(profile json.RawMessage) (*normalizedSubscription, error) {
	var body string
	if json.Unmarshal(profile, &body) != nil {
		return nil, errors.New("订阅内容格式错误")
	}
	return subscription.Normalize(body)
}
