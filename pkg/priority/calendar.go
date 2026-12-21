package priority

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

var (
	dateToken     = regexp.MustCompile(`今天|明天|后天|今晚|明晚|(?i:\btoday\b|\btomorrow\b)|[本这下]?(?:周|星期)[一二三四五六日天]|(?:[0-9]{4}年)?[0-9]{1,2}月[0-9]{1,2}[日号]|[0-9]{4}-[0-9]{2}-[0-9]{2}`)
	monthDay      = regexp.MustCompile(`^(?:([0-9]{4})年)?([0-9]{1,2})月([0-9]{1,2})[日号]$`)
	ambiguousDate = regexp.MustCompile(`(?:[上下本这]周|星期|周末|月底|下个月|[0-9][月/-][0-9]|[0-9]年|[0-9]天后|[0-9]小时后)`)
	pastOrDistant = regexp.MustCompile(`大后天|下下周|下下星期|上周|上星期`)
)

func calendarDay(text string, at time.Time) (time.Time, string, bool) {
	dates := dateToken.FindAllString(text, 2)
	if len(dates) > 1 {
		return at, "", false
	}
	date := ""
	if len(dates) == 1 {
		date = dates[0]
	}
	rest := strings.Replace(text, date, "", 1)
	if otherDate.MatchString(rest) || ambiguousDate.MatchString(rest) || pastOrDistant.MatchString(text) {
		return at, "", false
	}
	if date == "" {
		return at, "", true
	}
	before, after, _ := strings.Cut(text, date)
	after = strings.TrimSpace(after)
	if strings.HasPrefix(after, "的") || strings.HasPrefix(after, "之前的") || strings.HasPrefix(after, "前的") ||
		strings.HasPrefix(after, "开会") || strings.HasPrefix(after, "会议") || strings.HasSuffix(before, "关于") {
		return at, "", false
	}
	if strings.Contains(date, "-") {
		day, err := time.ParseInLocation(time.DateOnly, date, at.Location())
		return day, date, err == nil
	}
	if parts := monthDay.FindStringSubmatch(date); parts != nil {
		year, month, day := at.Year(), parseNumber(parts[2]), parseNumber(parts[3])
		if parts[1] != "" {
			year = parseNumber(parts[1])
		} else if at.Month() == time.December && month == 1 {
			year++
		}
		value := time.Date(year, time.Month(month), day, 0, 0, 0, 0, at.Location())
		valid := value.Year() == year && int(value.Month()) == month && value.Day() == day
		return value, date, valid && (parts[1] != "" || value.Format(time.DateOnly) >= at.Format(time.DateOnly))
	}
	if strings.Contains(date, "周") || strings.Contains(date, "星期") {
		letters := []rune(date)
		weekday := map[rune]int{'一': 0, '二': 1, '三': 2, '四': 3, '五': 4, '六': 5, '日': 6, '天': 6}[letters[len(letters)-1]]
		offset := weekday - (int(at.Weekday())+6)%7
		if strings.HasPrefix(date, "下") || offset < 0 && (strings.HasPrefix(date, "周") || strings.HasPrefix(date, "星期")) {
			offset += 7
		}
		return at.AddDate(0, 0, offset), date, offset >= 0
	}
	offset := map[string]int{"明天": 1, "明晚": 1, "后天": 2, "tomorrow": 1}[strings.ToLower(date)]
	return at.AddDate(0, 0, offset), date, true
}

func parseNumber(text string) int {
	value, _ := strconv.Atoi(text)
	return value
}
