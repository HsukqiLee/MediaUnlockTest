package core

import (
	"testing"
	"time"
)

func TestUpdateHTTPClientHasFiniteTimeout(t *testing.T) {
	if updateHTTPClient.Timeout <= 0 {
		t.Fatal("update HTTP client must have a finite timeout")
	}
	if updateHTTPClient.Timeout != 10*time.Second {
		t.Fatalf("update HTTP client timeout = %s, want 10s", updateHTTPClient.Timeout)
	}
}
