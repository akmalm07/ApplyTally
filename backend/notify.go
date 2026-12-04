package main

import (
	"context"
	"encoding/json"
	"fmt"
	"html/template"
	"log"
	"strings"
	"time"
)

// Email is one message to an account holder. The mailer renders Notice as
// both plain text and HTML.
type Email struct {
	To      string
	Subject string
	Tag     string
	Notice  Notice
}

// Notice is the body of a payment email: a title, a sentence, label/value
// lines like a receipt, and a closing note with a link.
type Notice struct {
	Title    string
	Lede     string
	Lines    []NoticeLine
	Note     string
	Link     string
	LinkText string
}

type NoticeLine struct{ Label, Value string }

func (n Notice) text() string {
	var b strings.Builder
	b.WriteString(n.Title + "\n\n" + n.Lede + "\n\n")
	for _, line := range n.Lines {
		b.WriteString(line.Label + ": " + line.Value + "\n")
	}
	if n.Note != "" {
		b.WriteString("\n" + n.Note + "\n")
	}
	if n.Link != "" {
		b.WriteString("\n" + n.LinkText + ": " + n.Link + "\n")
	}
	return b.String()
}

// noticeHTML matches the sign-in email: navy header with the logo, then the
// receipt lines. Every value is escaped by html/template.
var noticeHTML = template.Must(template.New("notice").Parse(`<!doctype html>
<html><body style="margin:0;padding:0;background:#efece2">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#efece2;padding:32px 12px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fbf9f1;border:1px solid #1c2a6b">
<tr><td style="background:#1c2a6b;padding:18px 24px">
{{if .Logo}}<img src="{{.Logo}}" width="36" height="36" alt="" style="display:inline-block;vertical-align:middle;border:0;border-radius:8px">{{end}}
<span style="display:inline-block;vertical-align:middle;margin-left:10px;font:700 20px Arial,sans-serif;color:#fbf9f1">ApplyTally</span>
</td></tr>
<tr><td style="padding:28px 24px 6px;font:700 24px/1.2 Arial,sans-serif;color:#1c2a6b">{{.Notice.Title}}</td></tr>
<tr><td style="padding:0 24px 18px;font:15px/1.5 Arial,sans-serif;color:#4d5a93">{{.Notice.Lede}}</td></tr>
<tr><td style="padding:0 24px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:2px solid #1c2a6b">
{{range .Notice.Lines}}<tr>
<td style="padding:10px 0;border-bottom:1px solid #c9cee3;font:14px Arial,sans-serif;color:#1c2a6b">{{.Label}}</td>
<td align="right" style="padding:10px 0;border-bottom:1px solid #c9cee3;font:15px 'Courier New',monospace;color:#2140b8">{{.Value}}</td>
</tr>{{end}}
</table>
</td></tr>
{{if .Notice.Note}}<tr><td style="padding:18px 24px 0;font:14px/1.5 Arial,sans-serif;color:#4d5a93">{{.Notice.Note}}</td></tr>{{end}}
{{if .Notice.Link}}<tr><td style="padding:20px 24px 28px"><a href="{{.Notice.Link}}" style="display:inline-block;padding:11px 18px;background:#2140b8;color:#fbf9f1;font:700 14px Arial,sans-serif;letter-spacing:1px;text-transform:uppercase;text-decoration:none">{{.Notice.LinkText}}</a></td></tr>{{else}}<tr><td style="padding:0 0 24px"></td></tr>{{end}}
</table>
</td></tr>
</table>
</body></html>`))

func dollars(cents int) string {
	return fmt.Sprintf("$%d.%02d", cents/100, cents%100)
}

func cardLabel(user User) string {
	brand := "Card"
	if user.CardBrand != "" {
		brand = strings.ToUpper(user.CardBrand[:1]) + user.CardBrand[1:]
	}
	last4 := user.CardLast4
	if last4 == "" {
		last4 = "····"
	}
	return brand + " ···· " + last4
}

func monthName(month string) string {
	if t, err := time.Parse("2006-01", month); err == nil {
		return t.Format("January 2006")
	}
	return month
}

func reference(id string) string {
	if len(id) > 10 {
		id = id[len(id)-10:]
	}
	return strings.ToUpper(id)
}

type sentNotice struct {
	Sent int64 `json:"sent"`
}

// notify sends email at most once per key, so webhook retries, repeated
// confirms and overlapping scheduler runs never send it twice. When sending
// fails the key is released, so a later run can try again.
func (c *cloudServices) notify(ctx context.Context, key string, email Email) {
	if email.To == "" {
		return
	}
	fresh := false
	err := c.auth.store.Tx(ctx, func(tx Tx) error {
		found, err := tx.Get("notices", key, &sentNotice{})
		if err != nil || found {
			return err
		}
		fresh = true
		return tx.Set("notices", key, sentNotice{Sent: c.auth.now().Unix()})
	})
	if err != nil || !fresh {
		if err != nil {
			log.Printf("notice %s: %v", strings.SplitN(key, ":", 2)[0], err)
		}
		return
	}
	if err := c.auth.mailer.send(ctx, email); err != nil {
		log.Printf("notice %s: %v", strings.SplitN(key, ":", 2)[0], err)
		_ = c.auth.store.Tx(ctx, func(tx Tx) error { return tx.Delete("notices", key) })
	}
}

func (c *cloudServices) accountLink() string {
	if c.siteURL == "" {
		return ""
	}
	return c.siteURL + "/account/"
}

// creditsReceipt is sent once when a credit purchase is applied.
func (c *cloudServices) creditsReceipt(user User, cents int, intentID string) Email {
	return Email{
		To:      user.Email,
		Subject: "Receipt: " + dollars(cents) + " of ApplyTally credits",
		Tag:     "applytally-receipt",
		Notice: Notice{
			Title: "Payment received",
			Lede:  dollars(cents) + " in credits is on your account and ready to use.",
			Lines: []NoticeLine{
				{"Credits added", dollars(cents)},
				{"Credit balance", dollars(user.CreditCents)},
				{"Date", c.auth.now().UTC().Format("Jan 2, 2006, 15:04 UTC")},
				{"Reference", reference(intentID)},
			},
			Note:     "Credits do not expire and are non-refundable. Choose whether credits or your card pay first on your account page.",
			Link:     c.accountLink(),
			LinkText: "View your account",
		},
	}
}

// billPaid is sent once when Stripe reports a monthly invoice paid.
func (c *cloudServices) billPaid(user User, usage MonthUsage, cents int, invoiceID string) Email {
	name := monthName(usage.Month)
	lines := []NoticeLine{{"Month", name}}
	if usage.Count > 0 {
		lines = append(lines, NoticeLine{"Applications", fmt.Sprint(usage.Count)})
	}
	lines = append(lines, NoticeLine{"Amount paid", dollars(cents)}, NoticeLine{"Reference", reference(invoiceID)})
	paidWith := "your saved card"
	if user.PaymentReady {
		paidWith = cardLabel(user)
	}
	return Email{
		To:      user.Email,
		Subject: "Your ApplyTally bill for " + name + " is paid",
		Tag:     "applytally-bill-paid",
		Notice: Notice{
			Title:    name + " bill paid",
			Lede:     dollars(cents) + " was charged to " + paidWith + ".",
			Lines:    lines,
			Note:     "Thank you. Your current month's charges appear on your account page.",
			Link:     c.accountLink(),
			LinkText: "View your account",
		},
	}
}

// monthReminder tells a card-billed account what it owes so far, one or two
// days before the month's bill.
func (c *cloudServices) monthReminder(user User, usage MonthUsage, billDate time.Time, daysLeft int) Email {
	name := strings.SplitN(monthName(usage.Month), " ", 2)[0]
	when := "In two days"
	if daysLeft == 1 {
		when = "Tomorrow"
	}
	cap := c.billing.pricing.MonthlyCapCents
	lines := []NoticeLine{
		{"Applications this month", fmt.Sprint(usage.Count)},
		{"On your card so far", dollars(usage.Cents)},
	}
	if usage.CreditCents > 0 {
		lines = append(lines, NoticeLine{"Paid with credits", dollars(usage.CreditCents)})
	}
	lines = append(lines,
		NoticeLine{"Monthly spending limit", dollars(cap)},
		NoticeLine{"Billed on", billDate.Format("Jan 2, 2006")},
	)
	return Email{
		To:      user.Email,
		Subject: "ApplyTally: " + dollars(usage.Cents) + " so far this month",
		Tag:     "applytally-reminder",
		Notice: Notice{
			Title: "Your " + name + " bill so far: " + dollars(usage.Cents),
			Lede: when + " your " + name + " bill is charged to " + cardLabel(user) +
				". Applications you approve before then are added to it.",
			Lines: lines,
			Note: "You never spend more than " + dollars(cap) +
				" a month, credits included. Once you reach it, applications are free until the 1st. Change how you pay on your account page.",
			Link:     c.accountLink(),
			LinkText: "Review your account",
		},
	}
}

// billDateFor is the first of the month after now, in UTC, when the month is
// invoiced; daysLeft counts whole days from today to it.
func billDateFor(now time.Time) (time.Time, int) {
	now = now.UTC()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	next := time.Date(now.Year(), now.Month()+1, 1, 0, 0, 0, 0, time.UTC)
	return next, int(next.Sub(today).Hours() / 24)
}

// sendReminders emails every account with card charges this month, two days
// and one day before the bill. Accounts paying only with credits owe nothing
// and get no reminder.
func (c *cloudServices) sendReminders(ctx context.Context, now time.Time) (sent int, err error) {
	billDate, daysLeft := billDateFor(now)
	if daysLeft != 1 && daysLeft != 2 {
		return 0, nil
	}
	month := monthOf(now.UTC())
	var due []MonthUsage
	err = c.auth.store.Query(ctx, Query{Collection: "usage", Equal: map[string]any{"month": month, "invoiced": false}}, func(_ string, data []byte) error {
		var usage MonthUsage
		if err := json.Unmarshal(data, &usage); err != nil {
			return err
		}
		if usage.Cents > 0 {
			due = append(due, usage)
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	for _, usage := range due {
		var user User
		found := false
		_ = c.auth.store.Tx(ctx, func(tx Tx) error {
			var err error
			found, err = tx.Get("users", usage.UserID, &user)
			return err
		})
		if !found {
			continue
		}
		c.notify(ctx, fmt.Sprintf("remind:%s:%s:%d", usage.UserID, month, daysLeft), c.monthReminder(user, usage, billDate, daysLeft))
		sent++
	}
	log.Printf("billing reminders %s (%d days left): %d accounts", month, daysLeft, sent)
	return sent, nil
}
