package io.github.lpfly2000.qinghehr;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.InputFilter;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** The only screen before a company URL has been checked. All QR work stays on-device. */
@SuppressLint("ViewConstructor") // Built in Java only. Actions and site state must be supplied by the host.
final class ConnectView extends ScrollView {
    interface Actions {
        void scan();
        void connect(String value);
        void forget();
    }
    static final int INK=0xff1d2545, SUB=0xff555f7d, BRAND=0xff5146d8, BASE=0xfff5f6fc;
    private static final int FULL=LayoutParams.MATCH_PARENT, WRAP=LayoutParams.WRAP_CONTENT;
    private final EditText address;
    private final TextView hint;
    private final Button scan, connect;
    private final LinearLayout column;
    private final boolean trial=BuildConfig.TRIAL;

    ConnectView(Context ctx, Actions actions, String known) {
        super(ctx);
        setBackgroundColor(BASE);
        setVerticalScrollBarEnabled(false);
        setFillViewport(true);
        setImportantForAutofill(IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        column=new LinearLayout(ctx);
        column.setFocusable(true);
        column.setFocusableInTouchMode(true);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(dp(22),dp(21),dp(22),dp(20));
        addView(column, new FrameLayout.LayoutParams(FULL, WRAP,Gravity.CENTER_HORIZONTAL));
        LinearLayout header=new LinearLayout(ctx);
        header.setGravity(Gravity.CENTER_VERTICAL);
        ImageView icon=new ImageView(ctx);
        icon.setImageResource(R.drawable.brand);
        icon.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        header.addView(icon,dp(39),dp(39));
        TextView name=label("青禾人事",20,INK,true);
        name.setPadding(dp(11),0,0,0);
        header.addView(name,new LinearLayout.LayoutParams(0,WRAP,1));
        TextView edition=label(trial?"同网体验":"企业版",12,trial?0xff895321:BRAND,true);
        edition.setPadding(dp(11),dp(5),dp(11),dp(5));
        edition.setBackground(shape(ctx,trial?0xffffedda:0xffeae9ff,9,0));
        header.addView(edition);
        add(header,0);
        Artwork art=new Artwork(ctx);
        art.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams artParams=new LinearLayout.LayoutParams(FULL,dp(125));
        artParams.topMargin=dp(21);
        column.addView(art,artParams);
        add(label(trial?"连接演示工作台":"连接企业工作台",26,INK,true),21);
        TextView intro=label(trial?"手机和电脑连同一 Wi-Fi。管理员在工作台点「手机端」，开启同网演示。"
            :"请向人事确认企业网址，或在电脑工作台点「手机端」，用下方按钮扫码。",14,SUB,false);
        intro.setLineSpacing(dp(3),1);
        add(intro,7);
        scan=action("扫描连接码",true);
        scan.setCompoundDrawablesRelativeWithIntrinsicBounds(R.drawable.scan,0,0,0);
        scan.setCompoundDrawablePadding(dp(8));
        scan.setPaddingRelative(dp(15),dp(8),dp(37),dp(8));
        scan.setOnClickListener(v->actions.scan());
        add(scan,18);
        LinearLayout divider=new LinearLayout(ctx);
        divider.setGravity(Gravity.CENTER);
        for(int i=0;i<2;i++) {
            View line=new View(ctx);
            line.setBackgroundColor(0xffdfe3f1);
            divider.addView(line,new LinearLayout.LayoutParams(0,dp(1),1));
            if (i==0){
                TextView title=label(trial?"或粘贴完整配对地址":"或输入企业网址",13,SUB,false);
                title.setPadding(dp(13),0,dp(13),0);
                divider.addView(title);
            }
        }
        add(divider,17);
        address=new EditText(ctx);
        address.setTextSize(15);
        address.setSingleLine();
        address.setSaveEnabled(false);
        address.setFilters(new InputFilter[]{new InputFilter.LengthFilter(1024)});
        address.setTextColor(INK);
        address.setHintTextColor(0xff747e98);
        address.setHint(trial?"请粘贴管理员提供的配对链接":"https://hr.example.com");
        address.setContentDescription(trial?"配对地址":"企业网址");
        address.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            | (trial? InputType.TYPE_TEXT_VARIATION_PASSWORD:InputType.TYPE_TEXT_VARIATION_URI));
        address.setTypeface(Typeface.DEFAULT);
        address.setImeOptions(EditorInfo.IME_ACTION_GO|EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        address.setPadding(dp(15),dp(10),dp(15),dp(10));
        address.setMinimumHeight(dp(50));
        address.setBackground(shape(ctx,Color.WHITE,13,0xffcfd5e7));
        address.setOnFocusChangeListener((v,focus)->v.setBackground(shape(ctx,Color.WHITE,13,focus?BRAND:0xffcfd5e7)));
        if(!trial&&!known.isEmpty()) address.setText(known);
        add(address,13);
        connect=action("核对并连接",false);
        connect.setOnClickListener(v->actions.connect(address.getText().toString()));
        address.setOnEditorActionListener((v,actionId,event)->{
            if(actionId==EditorInfo.IME_ACTION_GO) {connect.performClick();return true;}
            return false;
        });
        add(connect,12);
        hint=label("",14,0xff9f2b42,false);
        hint.setAccessibilityLiveRegion(ACCESSIBILITY_LIVE_REGION_POLITE);
        hint.setVisibility(GONE);
        add(hint,10);
        if(!trial&&!known.isEmpty()){
            Button forget=action("忘记此站点",false);
            forget.setTextSize(14);
            forget.setTypeface(Typeface.DEFAULT);
            forget.setBackground(new android.graphics.drawable.RippleDrawable(
                ColorStateList.valueOf(0x215146d8),shape(ctx,BASE,12,0),null));
            forget.setOnClickListener(v->actions.forget());
            add(forget,7);
        }
        TextView tips=label(trial?"体验码仅可配对一次，入口最多开放 30 分钟。使用局域网 HTTP 传输，请只用模拟资料。"
            :"仅连接受信任的 HTTPS 企业站点。应用只记住已核对的站点地址，密码由企业服务验证。",12,SUB,false);
        tips.setLineSpacing(dp(2),1);
        add(tips,16);
        column.requestFocus();
    }

    void status(boolean busy, String text) {
        scan.setEnabled(!busy);
        connect.setEnabled(!busy);
        address.setEnabled(!busy);
        connect.setText(busy?"正在核验站点…":"核对并连接");
        scan.setAlpha(busy?.55f:1);
        hint.setVisibility(text.isEmpty()?GONE:VISIBLE);
        hint.setText(text);
    }

    void clearing() {
        status(true,"");
        connect.setText("正在清除本机登录信息…");
    }

    void forgetInput() {
        if (trial) address.getText().clear();
    }

    @Override protected void onMeasure(int width, int height) {
        int max=dp(510);
        FrameLayout.LayoutParams lp=(FrameLayout.LayoutParams)column.getLayoutParams();
        lp.width=MeasureSpec.getSize(width)>max?max:FULL;
        super.onMeasure(width,height);
    }

    private void add(View v,int margin) {
        LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(FULL,WRAP);
        lp.topMargin=dp(margin);
        column.addView(v,lp);
    }

    private int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}

    private TextView label(String content,int size,int color,boolean bold) {
        TextView label=new TextView(getContext());
        label.setTextSize(size);
        label.setTextColor(color);
        label.setText(content);
        if(bold) label.setTypeface(Typeface.DEFAULT,Typeface.BOLD);
        return label;
    }

    private Button action(String text,boolean primary) {
        Button button=new Button(getContext(),null,android.R.attr.borderlessButtonStyle);
        button.setText(text);
        button.setAllCaps(false);
        button.setTextSize(16);
        button.setTypeface(Typeface.DEFAULT,Typeface.BOLD);
        button.setTextColor(primary?Color.WHITE:BRAND);
        button.setMinHeight(dp(50));
        button.setMinimumHeight(dp(50));
        button.setBackground(new android.graphics.drawable.RippleDrawable(ColorStateList.valueOf(0x33544ae0),
            shape(getContext(),primary?BRAND:Color.WHITE,13,primary?0:0xffceccef),null));
        return button;
    }

    private static GradientDrawable shape(Context ctx,int color,int radius,int border) {
        float d=ctx.getResources().getDisplayMetrics().density;
        GradientDrawable drawable=new GradientDrawable();
        drawable.setColor(color);drawable.setCornerRadius(radius*d);
        if(border!=0)drawable.setStroke(Math.round(d),border);
        return drawable;
    }

    /** A local vector scene in the colors of the workbench, with no network assets. */
    private static final class Artwork extends View {
        private final Paint p=new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path=new Path();
        private final android.graphics.RectF bounds=new android.graphics.RectF();
        private final LinearGradient sky=new LinearGradient(0,0,340,118,
            new int[]{0xffe2e4ff,0xffd3ddff,0xffc6ebf8},null,Shader.TileMode.CLAMP);
        Artwork(Context context){super(context);}
        private void box(Canvas c,int color,float l,float t,float r,float b,float radius) {
            p.setColor(color);c.drawRoundRect(l,t,r,b,radius,radius,p);
        }
        @Override protected void onDraw(Canvas c) {
            float height=125, width=height*getWidth()/Math.max(1,getHeight());
            c.save();c.scale(getHeight()/height,getHeight()/height);
            bounds.set(0,0,width,height);
            path.reset();path.addRoundRect(bounds,18,18,Path.Direction.CW);c.clipPath(path);
            p.setShader(sky);c.drawRect(bounds,p);p.setShader(null);
            p.setColor(0x88ffffff);c.drawCircle(width*.79f,36,25,p);
            p.setColor(0xffffdf94);c.drawCircle(width*.79f,36,19,p);
            p.setColor(0xffb6b6fa);c.drawOval(-width*.35f,60,width*.8f,170,p);
            p.setColor(0xff9794eb);c.drawOval(width*.18f,72,width*1.3f,203,p);
            p.setColor(0xff6ad2c0);c.drawOval(width*.57f,87,width*1.36f,176,p);
            p.setColor(0xff6864da);c.drawOval(-width*.5f,97,width*.74f,200,p);
            c.translate(width/2-10,0);
            box(c,0x24242778,-79,103,85,111,5);
            box(c,0xff423b97,-74,21,40,94,7);
            box(c,0xfffafafe,-70,25,36,89,4);
            box(c,0xffedeeff,-66,29,-43,85,3);
            box(c,0xff6e63e8,-63,34,-48,39,2);
            for(int i=0;i<4;i++)box(c,0xffc0c3eb,-63,45+i*8,-48,48+i*8,1.5f);
            box(c,0xffe3e6ff,-38,29,32,48,4);
            box(c,0xff8b83ee,-33,34,9,39,2);
            box(c,0xffbcb9f3,-33,42,-11,45,1);
            for(int i=0;i<3;i++)box(c,0xffd0d4ee,-36,56+i*10,-6,59+i*10,2);
            for(int i=0;i<5;i++)box(c,i%2==0?0xff8d82ed:0xff5dc5b7,0+i*7,75-(i*4)%16-i*2,4+i*7,82,2);
            box(c,0xff5651bd,-27,94,-7,104,1);box(c,0xfff0f3fe,-40,101,4,106,3);
            box(c,0xff322e72,28,37,72,111,8);
            box(c,0xffffffff,31,40,69,108,6);
            box(c,0xffc4caeb,44,43,56,45,2);
            p.setColor(0xffe6e4fe);c.drawCircle(50,64,14,p);
            p.setColor(0xff5a50d9);p.setStyle(Paint.Style.STROKE);p.setStrokeWidth(3);p.setStrokeCap(Paint.Cap.ROUND);
            path.reset();path.moveTo(44,64);path.lineTo(49,69);path.lineTo(57,59);c.drawPath(path,p);
            p.setStyle(Paint.Style.FILL);
            box(c,0xffe2e5fa,37,84,63,87,2);box(c,0xff7d73ed,37,92,63,100,3);
            c.restore();
        }
    }
}
