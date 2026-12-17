// Exercise the packaged Safari rules and content scripts on actual WebKit. All website
// data, permissions and extension settings belong to a disposable, windowless controller.
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

static void after(int seconds, dispatch_block_t completion) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, seconds * NSEC_PER_SEC), dispatch_get_main_queue(), completion);
}

static void checkPage(WKWebView *view, WKWebExtensionController *controller, WKWebExtensionContext *context) {
    NSString *js = @"({ready:document.readyState, regular:window.regular===1, ad:window.ad===1, tracker:window.tracker===1,"
                   @"box:getComputedStyle(document.getElementById('AD_300')).display,"
                   @"content:getComputedStyle(document.getElementById('content')).display})";
    [view evaluateJavaScript:js completionHandler:^(id state, NSError *error) {
        NSLog(@"WebKit %@, JS error %@, extension errors %@ %@", state, error, context.webExtension.errors, context.errors);
        BOOL ok = !error && !context.errors.count && !context.webExtension.errors.count
            && [state[@"ready"] isEqual:@"complete"] && [state[@"regular"] boolValue]
            && ![state[@"ad"] boolValue] && ![state[@"tracker"] boolValue]
            && [state[@"box"] isEqual:@"none"] && [state[@"content"] isEqual:@"block"];
        [controller unloadExtensionContext:context error:nil];
        exit(ok ? 0 : 1);
    }];
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 3) return 2;
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        [WKWebExtensionMatchPattern registerCustomURLScheme:@"safari-web-extension"];
        NSURL *source = [NSURL fileURLWithPath:@(argv[1]) isDirectory:YES];
        NSURL *fixture = [NSURL URLWithString:@(argv[2])];
        after(60, ^{ NSLog(@"WebKit test timed out"); exit(2); });
        [WKWebExtension extensionWithResourceBaseURL:source completionHandler:^(WKWebExtension *extension, NSError *error) {
            if (!extension) { NSLog(@"WebKit load failed: %@", error); exit(1); }
            WKWebExtensionControllerConfiguration *conf = [WKWebExtensionControllerConfiguration nonPersistentConfiguration];
            conf.defaultWebsiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
            WKWebExtensionController *controller = [[WKWebExtensionController alloc] initWithConfiguration:conf];
            WKWebExtensionContext *context = [WKWebExtensionContext contextForExtension:extension];
            context.baseURL = [NSURL URLWithString:@"safari-web-extension://adnone-test/"];
            context.hasAccessToPrivateData = YES;
            for (NSString *p in extension.requestedPermissions)
                [context setPermissionStatus:WKWebExtensionContextPermissionStatusGrantedExplicitly forPermission:p];
            for (WKWebExtensionMatchPattern *p in extension.allRequestedMatchPatterns)
                [context setPermissionStatus:WKWebExtensionContextPermissionStatusGrantedExplicitly forMatchPattern:p];
            WKWebViewConfiguration *config = [WKWebViewConfiguration new];
            config.webExtensionController = controller;
            config.websiteDataStore = conf.defaultWebsiteDataStore;
            WKWebView *view = [[WKWebView alloc] initWithFrame:NSMakeRect(0,0,850,650) configuration:config];
            NSError *loadError;
            if (![controller loadExtensionContext:context error:&loadError]) { NSLog(@"WebKit context failed: %@", loadError); exit(1); }
            [context loadBackgroundContentWithCompletionHandler:^(NSError *err) {
                if (err) { NSLog(@"Background error %@", err); exit(1); }
                // Rule compilation continues after the extension's background document loads.
                after(12, ^{
                    [view loadRequest:[NSURLRequest requestWithURL:fixture]];
                    after(5, ^{ checkPage(view, controller, context); });
                });
            }];
        }];
        [NSApp run];
    }
}
