package todo

import "testing"

func TestNormalize(t *testing.T) {
	c := Change{ID: "1", Title: "  交报告 ", Due: "2028-02-29"}
	if v, e := c.Normalize(); e != nil || v.Title != "交报告" {
		t.Fatal(v, e)
	}
	for _, bad := range []Change{{ID: "1", Title: " "}, {ID: "1", Title: "a", Due: "2027-02-29"}, {Title: "a"}} {
		if _, e := bad.Normalize(); e == nil {
			t.Fatal(bad)
		}
	}
}
