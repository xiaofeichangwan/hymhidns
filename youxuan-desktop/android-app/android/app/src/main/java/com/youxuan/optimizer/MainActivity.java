package com.youxuan.optimizer;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 本地插件（不在 node_modules 里）需要在这里手动注册，
        // 必须在 super.onCreate() 之前调用。
        registerPlugin(YouxuanProbe.class);
        super.onCreate(savedInstanceState);
    }
}
