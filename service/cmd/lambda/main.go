// main.go — Lambda entrypoint for pfsrd2-data-api.
//
// On cold start:
//  1. Compile the JS template engine, in the background
//  2. Load AWS config
//  3. Download/verify SQLite DB from S3 (ETag check)
//  4. Open SQLite connection
//  5. Start background DB watcher
//  6. Hand off to chi router via Lambda proxy adapter
package main

import (
	"context"
	"log"
	"os"

	"github.com/aws/aws-lambda-go/lambda"
	"github.com/aws/aws-sdk-go-v2/config"
	chiproxy "github.com/awslabs/aws-lambda-go-api-proxy/chi"

	"github.com/521studios/pfsrd2-data-api/internal/api"
	"github.com/521studios/pfsrd2-data-api/internal/jsengine"
	apps3 "github.com/521studios/pfsrd2-data-api/internal/s3"
	"github.com/521studios/pfsrd2-data-api/internal/startup"
)

func main() {
	ctx := context.Background()

	bucket := mustEnv("BUCKET_NAME")
	imageDomain := envOrDefault("IMAGE_DOMAIN", "images.pfsrd2.521studios.com")

	jsTemplates, err := api.ParseTemplateEngine(os.Getenv("TEMPLATE_ENGINE"))
	if err != nil {
		log.Fatal(err)
	}

	// Beside the DB download, which mostly waits for the network. Nothing waits for it
	// here, so a request that applies no template is never held up.
	if jsTemplates {
		go jsengine.Prepare()
	}

	awsCfg, err := config.LoadDefaultConfig(ctx)
	if err != nil {
		log.Fatalf("load aws config: %v", err)
	}

	s3Client := apps3.New(awsCfg, bucket)

	startupCfg := startup.Config{
		BucketName:    bucket,
		ImageDomain:   imageDomain,
		WatchInterval: os.Getenv("WATCHER_INTERVAL"),
		S3Client:      s3Client,
	}

	log.Printf("[cold start] downloading DB from s3://%s …", bucket)
	if err := startup.InitDB(ctx, startupCfg); err != nil {
		log.Fatalf("init db: %v", err)
	}

	startup.StartDBWatcher(ctx, startupCfg)

	router := api.NewRouter(api.Config{
		S3Client:    s3Client,
		ImageDomain: imageDomain,
		JSTemplates: jsTemplates,
		// Production runs one engine; staging runs both and logs differences.
		CompareTemplates: os.Getenv("ENV") == "staging",
	})

	adapter := chiproxy.NewV2(router)
	lambda.Start(adapter.ProxyWithContextV2)
}

func mustEnv(key string) string {
	v := os.Getenv(key)
	if v == "" {
		log.Fatalf("required env var %s not set", key)
	}
	return v
}

func envOrDefault(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
