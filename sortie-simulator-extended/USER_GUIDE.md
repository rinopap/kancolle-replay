# Sortie Simulator Extended 利用方法

1. シミュレータを開き、艦隊タブで艦隊を選びます。出撃構成で主力・支援などに割り当てます。
2. 艦娘や装備を選ぶときはセレクタの検索とフィルタを使います。所持データの置換と編成への反映はそれぞれ管理画面から実行し、編成反映前に差分を確認します。
3. 出撃ノードや敵艦隊を指定して実行します。RTA設定と時間統計を指定したときは結果欄で時間の分布を確認できます。A〜Gで設定・結果を比較できます。
4. DeckBuilderのダイアログでJSONを読み込み、出力欄からコピーできます。コピーしたテキストを他サービスへ貼り付ける際は含まれる編成を確認してください。
5. タブレット・スマートフォンでは左右のパネルを開くボタンと、選択画面の詳細ボタンを使用できます。フォルダ操作はメニューからも行えます。

## バックアップ・移行

切替前にフォルダ一括出力の `.kcsim-folder.json`、バックアップの `.kcsim`、所持管理の所持バックアップ、設定画面の設定JSONを別々に保存します。移行先で所持バックアップ、フォルダ、作業バックアップ、設定の順に明示的に取り込み、A〜G、所持データとの紐付け、設定を再読込後に確認してください。設定JSONが扱う設定は設定画面の選択範囲です。別の設定は元画面と見比べて確認してください。

## English UI

Switch the UI language in Settings. Assign a pool fleet to a sortie role, configure battles, run the simulation, and use slots A–G to compare. Export the folder tree, working backup, inventory backup and settings separately before changing sites. Import them into the new browser location and verify the result after reloading.

敵編成・友軍のKCNav取込では海域とマスを選んで取得します。「出撃を見る」は既存の戦闘リプレイヤーを開きます。共有URLを作成後、TinyURLを展開し、個人用のCreate TinyURLトークンで短縮できます。失敗時は表示された通常URLをコピーしてください。

上部の「DeckBuilder / 共有URL」にJSONまたは共有URLを貼り、Enterまたは「読込」でプレビューします。狭い画面では「その他」を開いてください。共有URLの対象は敵編成とルートです。適用先の枠・陣形を確認して適用してください。JSON/TXTは入力欄に1ファイルをドロップできます。左上メニューの「取込・出力」からファイル選択、DeckBuilder出力、前回の取込の取消・やり直しができます。

Paste a DeckBuilder JSON or shared URL into the toolbar and press Enter or Load. On narrow screens open More. Review the destination before applying.

## RTA比較

RTAを選ぶと通常攻略と無撤退攻略を同時に表示します。無撤退攻略は初回の実際の撤退で失敗と評価します。逸れやボスS未達だけなら再出撃できます。バケツ時間、目標秒数は同じ観測結果から切り替えられます。初回昼S・初回S・無撤退成功の分母は全試行です。出撃単位の撤退率には逸れも含まれます。

累積攻略率は指定秒までの成功数を全試行数で割ります。全試行p95は95%以上が成功した最初の時刻で、完了率が足りない場合は未到達です。成功時の分位点は成功した試行だけで計算します。詳細の失敗消費時間には無撤退攻略では最初の撤退までを算入します。従来の出撃回数分布と消費時間ヒストグラムは通常運用です。

○は同条件の2枠以上で完了率、全試行p50・p95、指定時の目標内成功率を比較した非支配候補です。比較基準は有効な選択枠、次に先頭の有効枠です。僅差には試行誤差があります。旧結果は再演算してください。100万試行超の分位点・末尾平均は0.1秒上端近似、目標内率は保守値です。
