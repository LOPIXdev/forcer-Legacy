#!/bin/bash
ACTION=$1
MEMORY='/path/to/legacy-workspace/MEMORY.md'

case $ACTION in
  in_session)
    sed -i 's/- session_durumu: .*/- session_durumu: in_session/' $MEMORY
    sed -i "s/- aktif_oturum_baslangic: .*/- aktif_oturum_baslangic: $(date +%H:%M)/" $MEMORY
    ;;
  on_break)
    BASLANGIC=$(grep 'aktif_oturum_baslangic' $MEMORY | grep -o '[0-9][0-9]:[0-9][0-9]')
    if [ -n "$BASLANGIC" ]; then
      NOW_MIN=$(date +%H:%M | awk -F: '{print $1*60+$2}')
      BAS_MIN=$(echo $BASLANGIC | awk -F: '{print $1*60+$2}')
      BLOK=$(( NOW_MIN - BAS_MIN ))
      MEVCUT=$(grep 'bugun_aktif_sure' $MEMORY | grep -o '[0-9]*$')
      YENI=$(( MEVCUT + BLOK ))
      sed -i "s/- bugun_aktif_sure: .*/- bugun_aktif_sure: $YENI/" $MEMORY
    fi
    MOLA_SAYISI=$(grep 'bugun_mola_sayisi' $MEMORY | grep -o '[0-9]*$')
    YENI_SAYI=$(( MOLA_SAYISI + 1 ))
    sed -i "s/- bugun_mola_sayisi: .*/- bugun_mola_sayisi: $YENI_SAYI/" $MEMORY
    sed -i 's/- session_durumu: .*/- session_durumu: on_break/' $MEMORY
    sed -i "s/- mola_baslangic: .*/- mola_baslangic: $(date +%H:%M)/" $MEMORY
    ;;
  devam)
    MOLA_START=$(grep 'mola_baslangic' $MEMORY | grep -o '[0-9][0-9]:[0-9][0-9]')
    if [ -n "$MOLA_START" ]; then
      NOW_MIN=$(date +%H:%M | awk -F: '{print $1*60+$2}')
      MOLA_MIN=$(echo $MOLA_START | awk -F: '{print $1*60+$2}')
      SURE=$(( NOW_MIN - MOLA_MIN ))
      MEVCUT=$(grep 'bugun_toplam_mola_sure' $MEMORY | grep -o '[0-9]*$')
      YENI=$(( MEVCUT + SURE ))
      sed -i "s/- bugun_toplam_mola_sure: .*/- bugun_toplam_mola_sure: $YENI/" $MEMORY
    fi
    sed -i 's/- session_durumu: .*/- session_durumu: in_session/' $MEMORY
    sed -i 's/- mola_baslangic: .*/- mola_baslangic: -/' $MEMORY
    sed -i "s/- aktif_oturum_baslangic: .*/- aktif_oturum_baslangic: $(date +%H:%M)/" $MEMORY
    ;;
  idle)
    sed -i 's/- session_durumu: .*/- session_durumu: idle/' $MEMORY
    ;;
esac
