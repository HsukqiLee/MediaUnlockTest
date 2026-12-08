package core

import (
	"bufio"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/bogdanfinn/tls-client"
)

func TestIPv6ClientCanReachIPv4HTTPProxy(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()

	reached := make(chan string, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		line, err := bufio.NewReader(conn).ReadString('\n')
		if err == nil {
			reached <- line
		}
	}()

	oldProxy := HTTPProxy
	oldSocksProxy := SocksProxy
	HTTPProxy = "http://" + listener.Addr().String()
	SocksProxy = ""
	defer func() {
		HTTPProxy = oldProxy
		SocksProxy = oldSocksProxy
	}()

	client, err := tls_client.NewHttpClient(tls_client.NewNoopLogger(), buildClientOptions(true, false)...)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = client.Get("https://example.com/")

	select {
	case line := <-reached:
		if !strings.HasPrefix(line, "CONNECT example.com:443 ") {
			t.Fatalf("proxy received %q, want an HTTPS CONNECT request", line)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("IPv6-mode client did not reach the IPv4 HTTP proxy")
	}
}
